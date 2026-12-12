"""通过 123 云盘官方 WebDAV 将发布的安装包自动直传到直链空间目录。

用法示例（默认绕过系统 HTTP 代理直连国内 webdav.123pan.cn）：

    # 上传单个或多个文件
    $env:PAN123_WEBDAV_USER = "你的123云盘账号(手机号/邮箱)"
    $env:PAN123_WEBDAV_PASS = "你的123云盘WebDAV应用密码"
    python packaging/upload-123pan.py packaging/dist/installer/TiYouJu-Setup-3.3.2.exe

    # 从发布产物目录自动挑选安装包 / 便携版 / 技能包，并仅保留最近 3 个版本
    python packaging/upload-123pan.py --release-dir packaging/dist/releases/3.3.2-public --keep-versions 3 --skip-if-unconfigured

说明：
    - 仅同步大体积二进制包（TiYouJu-Setup-*.exe、QuestionBankCard-*-portable.zip、tiyouju-skill.zip）；
      SHA256SUMS.txt 与 install.ps1 继续由 GitHub / Cloudflare R2 独立提供以保证完整性校验隔离。
    - 带版本号的包上传前先 HEAD：若远端已存在且字节数一致则自动跳过（传 --force 可强制覆盖）。
    - tiyouju-skill.zip 文件名不含版本号，每次发版都会覆盖上传。
    - 429 / 5xx / 网络抖动自动指数退避重试；401 / 403 立即报错不盲目重试。
"""

from __future__ import annotations

import argparse
import base64
import getpass
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

DEFAULT_BASE_URL = "https://webdav.123pan.cn/webdav"
DEFAULT_DIR = "tiyouju-releases"

INSTALLER_RE = re.compile(r"^TiYouJu-Setup-(\d+(?:\.\d+)*)\.exe$", re.IGNORECASE)
PORTABLE_RE = re.compile(r"^QuestionBankCard-(\d+(?:\.\d+)*)-portable\.zip$", re.IGNORECASE)
UNVERSIONED_ASSET_NAMES = {"tiyouju-skill.zip"}
RETRYABLE_HTTP_STATUSES = {408, 425, 429, 500, 502, 503, 504}


def encode_segments(rel_path: str) -> str:
    return "/".join(urllib.parse.quote(seg, safe="") for seg in rel_path.split("/") if seg)


def version_key(version_text: str) -> tuple[int, ...]:
    return tuple(int(part) for part in re.findall(r"\d+", version_text))


def extract_asset_version(file_name: str) -> str | None:
    for pattern in (INSTALLER_RE, PORTABLE_RE):
        match = pattern.match(file_name)
        if match:
            return match.group(1)
    return None


def is_versioned_release_asset(file_name: str) -> bool:
    return extract_asset_version(file_name) is not None


def select_release_assets(release_dir: Path, *, installer_only: bool = False) -> list[Path]:
    """从发布目录挑选需同步到 123 云盘直链空间的二进制包。

    installer_only 时跳过便携版：GitHub 海外 runner 单线程 PUT 到国内
    WebDAV 实测仅约 0.02 MB/s（71MB 便携版约需 58 分钟），便携版改走
    R2/GitHub，只同步主下载的安装包（约 19 分钟）和技能包。
    """
    if not release_dir.is_dir():
        raise FileNotFoundError(f"找不到发布目录：{release_dir}")
    selected: list[Path] = []
    for path in sorted(release_dir.iterdir(), key=lambda p: p.name.lower()):
        if not path.is_file():
            continue
        name = path.name
        if installer_only and PORTABLE_RE.match(name):
            continue
        if is_versioned_release_asset(name) or name.lower() in UNVERSIONED_ASSET_NAMES:
            selected.append(path)
    return selected


def parse_propfind_names(xml_bytes: bytes, dir_rel_path: str) -> list[str]:
    """解析 WebDAV PROPFIND (Depth: 1) XML，返回目标目录下的直接文件名列表。"""
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError:
        return []
    target_tail = dir_rel_path.strip("/").split("/")[-1] if dir_rel_path.strip("/") else ""
    names: list[str] = []
    seen: set[str] = set()
    for elem in root.iter():
        if not elem.tag.lower().endswith("href") or not elem.text:
            continue
        href = elem.text.strip()
        if href.endswith("/"):
            continue
        parsed_path = urllib.parse.urlparse(href).path
        raw_name = parsed_path.rsplit("/", 1)[-1]
        name = urllib.parse.unquote(raw_name).strip()
        if not name or name == target_tail or name in seen:
            continue
        seen.add(name)
        names.append(name)
    return names


def plan_prune_targets(
    remote_names: list[str], keep_versions: int, protected_versions: set[str] | None = None
) -> list[str]:
    """按版本号自然降序保留最新 keep_versions 个版本，返回应删除的旧文件名列表。"""
    if keep_versions <= 0:
        return []
    protected = {version_key(v) for v in (protected_versions or set()) if v}
    by_version: dict[tuple[int, ...], list[str]] = {}
    for name in remote_names:
        ver = extract_asset_version(name)
        if not ver:
            continue
        by_version.setdefault(version_key(ver), []).append(name)
    ordered_versions = sorted(by_version.keys(), reverse=True)
    kept = set(ordered_versions[:keep_versions]) | protected
    stale: list[str] = []
    for ver in ordered_versions:
        if ver in kept:
            continue
        stale.extend(sorted(by_version[ver]))
    return stale


def make_opener(use_proxy: bool) -> urllib.request.OpenerDirector:
    if use_proxy:
        return urllib.request.build_opener()
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _open_with_retry(
    opener: urllib.request.OpenerDirector,
    build_request,
    *,
    timeout: float,
    retries: int,
    retry_delay: float,
    accept_http_errors: set[int] | None = None,
) -> tuple[int, dict[str, str], bytes]:
    """执行 HTTP 请求并在可重试状态码/网络错误时指数退避重试。"""
    accepted = accept_http_errors or set()
    attempts = max(1, retries + 1)
    for attempt in range(1, attempts + 1):
        req, closer = build_request()
        try:
            with opener.open(req, timeout=timeout) as resp:
                status = resp.status
                headers = {k.lower(): v for k, v in resp.headers.items()}
                body = resp.read()
                return status, headers, body
        except urllib.error.HTTPError as exc:
            code = exc.code
            headers = {k.lower(): v for k, v in exc.headers.items()} if exc.headers else {}
            if code in accepted:
                return code, headers, b""
            if code in (401, 403):
                raise RuntimeError(f"123 云盘 WebDAV 认证失败（HTTP {code}），请检查账号与应用密码。") from exc
            if code in RETRYABLE_HTTP_STATUSES and attempt < attempts:
                wait = retry_delay * (2 ** (attempt - 1))
                print(f"  收到 HTTP {code}，{wait:.1f}s 后重试（第 {attempt}/{retries} 次）...")
                if wait > 0:
                    time.sleep(wait)
                continue
            raise RuntimeError(f"WebDAV 请求失败（HTTP {code}）。") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            if attempt < attempts:
                wait = retry_delay * (2 ** (attempt - 1))
                print(f"  网络异常（{exc}），{wait:.1f}s 后重试（第 {attempt}/{retries} 次）...")
                if wait > 0:
                    time.sleep(wait)
                continue
            raise RuntimeError(f"连接 123 云盘 WebDAV 失败：{exc}") from exc
        finally:
            if closer is not None:
                closer()
    raise RuntimeError("WebDAV 请求重试次数已耗尽。")


def ensure_dirs(
    opener: urllib.request.OpenerDirector,
    base_url: str,
    rel_dir: str,
    auth: str,
    *,
    retries: int = 2,
    retry_delay: float = 2.0,
) -> None:
    parts = [p for p in rel_dir.strip("/").split("/") if p]
    for i in range(1, len(parts) + 1):
        sub = "/".join(parts[:i])
        url = f"{base_url}/{encode_segments(sub)}/"
        status, _, _ = _open_with_retry(
            opener,
            lambda u=url: (urllib.request.Request(u, method="MKCOL", headers={"Authorization": auth}), None),
            timeout=20,
            retries=retries,
            retry_delay=retry_delay,
            accept_http_errors={200, 201, 204, 301, 302, 405, 409},
        )
        if status not in (200, 201, 204, 301, 302, 405, 409):
            raise RuntimeError(f"创建远端目录 /{sub}/ 失败（HTTP {status}）。")


def head_remote_size(
    opener: urllib.request.OpenerDirector, url: str, auth: str, *, retries: int = 1, retry_delay: float = 1.5
) -> tuple[bool, int | None]:
    status, headers, _ = _open_with_retry(
        opener,
        lambda: (urllib.request.Request(url, method="HEAD", headers={"Authorization": auth}), None),
        timeout=20,
        retries=retries,
        retry_delay=retry_delay,
        accept_http_errors={404},
    )
    if status == 404:
        return False, None
    raw_len = headers.get("content-length", "").strip()
    return True, int(raw_len) if raw_len.isdigit() else None


def upload_file(
    opener: urllib.request.OpenerDirector,
    url: str,
    file_path: Path,
    auth: str,
    *,
    retries: int = 3,
    retry_delay: float = 2.0,
) -> None:
    total = file_path.stat().st_size
    start = time.monotonic()

    def build_put():
        fp = file_path.open("rb")
        req = urllib.request.Request(
            url,
            data=fp,
            method="PUT",
            headers={"Authorization": auth, "Content-Type": "application/octet-stream", "Content-Length": str(total)},
        )
        return req, fp.close

    status, _, _ = _open_with_retry(opener, build_put, timeout=600, retries=retries, retry_delay=retry_delay)
    if status not in (200, 201, 204):
        raise RuntimeError(f"上传返回异常状态码 HTTP {status}。")
    elapsed = max(time.monotonic() - start, 0.01)
    mb = total / (1024 * 1024)
    print(f"  PUT OK ({status})  {mb:.2f} MB  用时 {elapsed:.1f}s  ({mb / elapsed:.2f} MB/s)")


def prune_old_versions(
    opener: urllib.request.OpenerDirector,
    base_url: str,
    rel_dir: str,
    auth: str,
    *,
    keep_versions: int,
    protected_versions: set[str],
    retries: int = 1,
    retry_delay: float = 1.5,
) -> list[str]:
    if keep_versions <= 0:
        return []
    dir_url = f"{base_url}/{encode_segments(rel_dir)}/" if rel_dir else f"{base_url}/"
    status, _, body = _open_with_retry(
        opener,
        lambda: (
            urllib.request.Request(dir_url, method="PROPFIND", headers={"Authorization": auth, "Depth": "1"}),
            None,
        ),
        timeout=25,
        retries=retries,
        retry_delay=retry_delay,
        accept_http_errors={207, 404, 405},
    )
    if status not in (200, 207) or not body:
        print(f"  跳过旧版清理（PROPFIND HTTP {status}）。")
        return []
    remote_names = parse_propfind_names(body, rel_dir)
    stale = plan_prune_targets(remote_names, keep_versions, protected_versions)
    deleted: list[str] = []
    for name in stale:
        rel = f"{rel_dir}/{name}" if rel_dir else name
        target_url = f"{base_url}/{encode_segments(rel)}"
        del_status, _, _ = _open_with_retry(
            opener,
            lambda u=target_url: (urllib.request.Request(u, method="DELETE", headers={"Authorization": auth}), None),
            timeout=20,
            retries=retries,
            retry_delay=retry_delay,
            accept_http_errors={200, 204, 404},
        )
        if del_status in (200, 204):
            deleted.append(name)
            print(f"  PRUNED old asset: {name}")
    return deleted


def sync_files(
    paths: list[Path],
    *,
    opener: urllib.request.OpenerDirector,
    base_url: str,
    rel_dir: str,
    auth: str,
    force: bool = False,
    retries: int = 3,
    retry_delay: float = 2.0,
    keep_versions: int = 0,
) -> dict[str, list[str]]:
    if rel_dir:
        print(f"检查远端目录 /{rel_dir}/ ...")
        ensure_dirs(opener, base_url, rel_dir, auth, retries=min(retries, 2), retry_delay=retry_delay)

    uploaded: list[str] = []
    skipped: list[str] = []
    protected_versions: set[str] = set()

    for path in paths:
        ver = extract_asset_version(path.name)
        if ver:
            protected_versions.add(ver)
        local_size = path.stat().st_size
        rel = f"{rel_dir}/{path.name}" if rel_dir else path.name
        target_url = f"{base_url}/{encode_segments(rel)}"

        if not force and is_versioned_release_asset(path.name):
            exists, remote_size = head_remote_size(
                opener, target_url, auth, retries=min(retries, 1), retry_delay=retry_delay
            )
            if exists and remote_size == local_size:
                print(f"跳过 {path.name}（远端已存在且大小一致：{local_size} bytes）")
                skipped.append(path.name)
                continue

        print(f"上传 {path.name} -> /{rel}")
        upload_file(opener, target_url, path, auth, retries=retries, retry_delay=retry_delay)
        exists, remote_size = head_remote_size(
            opener, target_url, auth, retries=min(retries, 1), retry_delay=retry_delay
        )
        if not exists:
            raise RuntimeError(f"远端校验失败：上传后 HEAD 未找到 {path.name}")
        if remote_size is not None and remote_size != local_size:
            raise RuntimeError(f"远端校验大小不一致：远端 {remote_size} != 本地 {local_size}")
        print(f"  HEAD VERIFIED  size={remote_size if remote_size is not None else 'unknown'} bytes")
        uploaded.append(path.name)

    pruned: list[str] = []
    if keep_versions > 0:
        try:
            pruned = prune_old_versions(
                opener,
                base_url,
                rel_dir,
                auth,
                keep_versions=keep_versions,
                protected_versions=protected_versions,
                retries=min(retries, 1),
                retry_delay=retry_delay,
            )
        except Exception as exc:  # noqa: BLE001
            print(f"  警告：清理旧版本失败（不影响本次上传）：{exc}", file=sys.stderr)

    return {"uploaded": uploaded, "skipped": skipped, "pruned": pruned}


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(description="上传题有据发布包到 123 云盘直链空间（WebDAV）")
    parser.add_argument("files", nargs="*", help="待上传的本地文件路径")
    parser.add_argument(
        "--release-dir", default="", help="发布产物目录（自动挑选 .exe / portable.zip / tiyouju-skill.zip）"
    )
    parser.add_argument(
        "--dir", default=os.environ.get("PAN123_DIR", DEFAULT_DIR), help=f"直链空间目录（默认 {DEFAULT_DIR}）"
    )
    parser.add_argument("--subdir", default="", help="可选子目录，如 v3.3.2（flat 布局留空）")
    parser.add_argument("--base-url", default=os.environ.get("PAN123_WEBDAV_URL", DEFAULT_BASE_URL))
    parser.add_argument("--retries", type=int, default=3, help="429/5xx/网络抖动重试次数（默认 3）")
    parser.add_argument(
        "--keep-versions", type=int, default=0, help="滚动保留最新 N 个历史版本，0 表示不清理（默认 0）"
    )
    parser.add_argument(
        "--installer-only", action="store_true", help="只同步安装包与技能包，跳过便携版（便携版走 R2/GitHub）"
    )
    parser.add_argument("--force", action="store_true", help="忽略远端同名同大小文件，强制重新上传")
    parser.add_argument(
        "--skip-if-unconfigured", action="store_true", help="未配置 WebDAV 凭据时跳过并返回 0（适合 CI/自动脚本）"
    )
    parser.add_argument("--use-proxy", action="store_true", help="走系统代理（默认直连国内）")
    parser.add_argument("--dry-run", action="store_true", help="仅检查参数与路径，不执行上传")
    args = parser.parse_args(argv)

    paths: list[Path] = []
    seen_resolved: set[Path] = set()
    if args.release_dir:
        try:
            for item in select_release_assets(Path(args.release_dir), installer_only=args.installer_only):
                resolved = item.resolve()
                if resolved not in seen_resolved:
                    seen_resolved.add(resolved)
                    paths.append(item)
        except FileNotFoundError as exc:
            print(f"错误：{exc}", file=sys.stderr)
            return 2

    for raw in args.files:
        p = Path(raw)
        if not p.is_file():
            print(f"错误：找不到文件 {p}", file=sys.stderr)
            return 2
        resolved = p.resolve()
        if resolved not in seen_resolved:
            seen_resolved.add(resolved)
            paths.append(p)

    if not paths:
        print("错误：未指定任何待上传文件（请传文件路径或 --release-dir）。", file=sys.stderr)
        return 2

    base_url = args.base_url.rstrip("/")
    rel_dir = "/".join(seg for seg in (args.dir.strip("/"), args.subdir.strip("/")) if seg)

    if args.dry_run:
        for p in paths:
            rel = f"{rel_dir}/{p.name}" if rel_dir else p.name
            mode = "HEAD跳过同大小" if (not args.force and is_versioned_release_asset(p.name)) else "总是覆盖"
            print(f"[DRY-RUN] {p} ({p.stat().st_size} bytes, {mode}) -> {base_url}/{encode_segments(rel)}")
        if args.keep_versions > 0:
            print(f"[DRY-RUN] 上传完成后滚动保留最近 {args.keep_versions} 个版本")
        return 0

    user = os.environ.get("PAN123_WEBDAV_USER", "").strip()
    password = os.environ.get("PAN123_WEBDAV_PASS", "")
    if not user or not password:
        if args.skip_if_unconfigured:
            print("未配置 PAN123_WEBDAV_USER / PAN123_WEBDAV_PASS，跳过 123 云盘自动同步（官网会自动回落 R2）。")
            return 0
        if not sys.stdin.isatty():
            print("错误：非交互环境下缺少 PAN123_WEBDAV_USER 或 PAN123_WEBDAV_PASS。", file=sys.stderr)
            return 2
        user = user or input("123 云盘 WebDAV 账号: ").strip()
        password = password or getpass.getpass("123 云盘 WebDAV 应用密码: ")

    if not user or not password:
        print("错误：缺少 WebDAV 账号或应用密码。", file=sys.stderr)
        return 2

    token = base64.b64encode(f"{user}:{password}".encode()).decode("ascii")
    auth = f"Basic {token}"
    opener = make_opener(args.use_proxy)

    summary = sync_files(
        paths,
        opener=opener,
        base_url=base_url,
        rel_dir=rel_dir,
        auth=auth,
        force=args.force,
        retries=max(0, args.retries),
        keep_versions=max(0, args.keep_versions),
    )
    print(
        f"\n123 云盘同步完成：上传 {len(summary['uploaded'])} 个，"
        f"跳过 {len(summary['skipped'])} 个，清理旧版 {len(summary['pruned'])} 个。"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
