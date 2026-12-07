"""通过 123 云盘官方 WebDAV 将本地发布的安装包直传到直链空间目录。

用法示例（建议直连国内宽带运行，脚本默认绕过系统 HTTP 代理直连 123pan.cn）：

    $env:PAN123_WEBDAV_USER = "你的123云盘账号(手机号/邮箱)"
    $env:PAN123_WEBDAV_PASS = "你的123云盘WebDAV应用密码"
    python packaging/upload-123pan.py packaging/dist/installer/TiYouJu-Setup-3.3.2.exe

可选参数：
    --dir tiyouju-releases    目标目录（须在 123 云盘网页端启用直链空间，默认 tiyouju-releases）
    --subdir v3.3.2           可选子目录（对应 wrangler.toml 的 PAN123_LAYOUT = "versioned"）
    --base-url https://webdav.123pan.cn/webdav
    --use-proxy               如需走系统代理时显式传入（默认直连国内）
    --dry-run                 仅打印目标路径与文件大小，不上传
"""

from __future__ import annotations

import argparse
import base64
import getpass
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DEFAULT_BASE_URL = "https://webdav.123pan.cn/webdav"
DEFAULT_DIR = "tiyouju-releases"


def encode_segments(rel_path: str) -> str:
    return "/".join(urllib.parse.quote(seg, safe="") for seg in rel_path.split("/") if seg)


def make_opener(use_proxy: bool) -> urllib.request.OpenerDirector:
    if use_proxy:
        return urllib.request.build_opener()
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def ensure_dirs(opener: urllib.request.OpenerDirector, base_url: str, rel_dir: str, auth: str) -> None:
    parts = [p for p in rel_dir.strip("/").split("/") if p]
    for i in range(1, len(parts) + 1):
        sub = "/".join(parts[:i])
        url = f"{base_url}/{encode_segments(sub)}/"
        req = urllib.request.Request(url, method="MKCOL", headers={"Authorization": auth})
        try:
            with opener.open(req, timeout=20) as resp:
                status = resp.status
        except urllib.error.HTTPError as exc:
            status = exc.code
        if status in (200, 201, 204, 301, 302, 405, 409):
            continue
        if status in (401, 403):
            raise RuntimeError(f"123 云盘 WebDAV 认证失败（HTTP {status}），请检查账号与应用密码。")
        raise RuntimeError(f"创建远端目录 /{sub}/ 失败（HTTP {status}）。")


def upload_file(opener: urllib.request.OpenerDirector, url: str, file_path: Path, auth: str) -> None:
    total = file_path.stat().st_size
    start = time.monotonic()
    with file_path.open("rb") as fp:
        req = urllib.request.Request(
            url,
            data=fp,
            method="PUT",
            headers={
                "Authorization": auth,
                "Content-Type": "application/octet-stream",
                "Content-Length": str(total),
            },
        )
        try:
            with opener.open(req, timeout=600) as resp:
                status = resp.status
        except urllib.error.HTTPError as exc:
            if exc.code in (401, 403):
                raise RuntimeError(f"上传被拒绝（HTTP {exc.code}），请确认 WebDAV 凭据与会员权限。") from exc
            raise RuntimeError(f"上传失败（HTTP {exc.code}）。") from exc
    if status not in (200, 201, 204):
        raise RuntimeError(f"上传返回异常状态码 HTTP {status}。")
    elapsed = max(time.monotonic() - start, 0.01)
    mb = total / (1024 * 1024)
    print(f"  PUT OK ({status})  {mb:.2f} MB  用时 {elapsed:.1f}s  ({mb / elapsed:.2f} MB/s)")


def verify_head(opener: urllib.request.OpenerDirector, url: str, expected_size: int, auth: str) -> None:
    req = urllib.request.Request(url, method="HEAD", headers={"Authorization": auth})
    with opener.open(req, timeout=20) as resp:
        raw_len = resp.headers.get("Content-Length")
    remote_size = int(raw_len) if raw_len and raw_len.isdigit() else None
    if remote_size is not None and remote_size != expected_size:
        raise RuntimeError(f"远端校验大小不一致：远端 {remote_size} != 本地 {expected_size}")
    print(f"  HEAD VERIFIED  size={remote_size if remote_size is not None else 'unknown'} bytes")


def main() -> int:
    parser = argparse.ArgumentParser(description="上传题有据发布包到 123 云盘直链空间（WebDAV）")
    parser.add_argument("files", nargs="+", help="待上传的本地文件路径")
    parser.add_argument("--dir", default=os.environ.get("PAN123_DIR", DEFAULT_DIR), help=f"直链空间目录（默认 {DEFAULT_DIR}）")
    parser.add_argument("--subdir", default="", help="可选子目录，如 v3.3.2（flat 布局留空）")
    parser.add_argument("--base-url", default=os.environ.get("PAN123_WEBDAV_URL", DEFAULT_BASE_URL))
    parser.add_argument("--use-proxy", action="store_true", help="走系统代理（默认直连国内）")
    parser.add_argument("--dry-run", action="store_true", help="仅检查参数与路径，不执行上传")
    args = parser.parse_args()

    paths = [Path(f) for f in args.files]
    for p in paths:
        if not p.is_file():
            print(f"错误：找不到文件 {p}", file=sys.stderr)
            return 2

    base_url = args.base_url.rstrip("/")
    rel_dir = "/".join(seg for seg in (args.dir.strip("/"), args.subdir.strip("/")) if seg)

    if args.dry_run:
        for p in paths:
            rel = f"{rel_dir}/{p.name}" if rel_dir else p.name
            print(f"[DRY-RUN] {p} ({p.stat().st_size} bytes) -> {base_url}/{encode_segments(rel)}")
        return 0

    user = os.environ.get("PAN123_WEBDAV_USER", "").strip() or input("123 云盘 WebDAV 账号: ").strip()
    password = os.environ.get("PAN123_WEBDAV_PASS", "") or getpass.getpass("123 云盘 WebDAV 应用密码: ")
    if not user or not password:
        print("错误：缺少 WebDAV 账号或应用密码。", file=sys.stderr)
        return 2

    token = base64.b64encode(f"{user}:{password}".encode()).decode("ascii")
    auth = f"Basic {token}"
    opener = make_opener(args.use_proxy)

    if rel_dir:
        print(f"检查远端目录 /{rel_dir}/ ...")
        ensure_dirs(opener, base_url, rel_dir, auth)

    for p in paths:
        rel = f"{rel_dir}/{p.name}" if rel_dir else p.name
        target_url = f"{base_url}/{encode_segments(rel)}"
        print(f"上传 {p.name} -> /{rel}")
        upload_file(opener, target_url, p, auth)
        verify_head(opener, target_url, p.stat().st_size, auth)

    print("\n全部上传并校验完成。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
