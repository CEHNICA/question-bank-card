"""局域网访问（第一期）：手机 / 平板浏览器在同一 Wi-Fi 下访问题有据题库。

安全模型借鉴 ChalkLee 0.7.0「远程访问」的公开设计（独立实现，不复制其代码）：

- 默认关闭；打开后电脑上显示局域网地址、二维码和 6 位数字配对码。
- 配对码 10 分钟内有效，用一次即废，连续输错 5 次自动换一个。
- 配对成功发一张 256 位随机凭据：设备自己保存，这里只存 SHA-256 摘要。
- 来源只认回环与私有网段（含 Tailscale 100.64/10）；Host 只认 IP 字面量、
  ``localhost`` 与 ``*.ts.net``。
- 同一地址 10 分钟内失败 10 次，封 10 分钟（配对码错、凭据错都算）。
- 关掉开关后设备记录保留，重新打开不用重新配对。

状态存在 ``DATA_ROOT/lan-access.json``：``enabled``、``devices``、``pairing``。
配对码是短时、一次性、只在屏幕上展示的口令，明文存在本机文件里方便重启后
继续显示；设备凭据（长期有效）只存摘要，不落盘明文。
"""

from __future__ import annotations

import contextlib
import copy
import hashlib
import hmac
import ipaddress
import json
import math
import os
import re
import secrets
import socket
import tempfile
import threading
import time
import uuid
from collections import deque
from datetime import UTC, datetime
from pathlib import Path

from django.conf import settings

# ---------------------------------------------------------------- 常量

DEVICE_COOKIE = "qb_lan_token"
COOKIE_MAX_AGE = 180 * 24 * 3600  # 180 天
DEVICE_NAME_LIMIT = 40
MAX_DEVICES = 50

PAIRING_CODE_LIFETIME_SECONDS = 10 * 60  # 10 分钟
PAIRING_CODE_ATTEMPTS = 5  # 连错 5 次换码

THROTTLE_LIMIT = 10  # 10 次失败
THROTTLE_WINDOW_SECONDS = 10 * 60  # 在 10 分钟内
THROTTLE_BLOCK_SECONDS = 10 * 60  # 封 10 分钟
_THROTTLE_MAX_ENTRIES = 1024

STATE_FILENAME = "lan-access.json"
_STATE_VERSION = 1
_LAST_SEEN_TOUCH_SECONDS = 60  # 「最近在线」最多每分钟落一次盘

TOKEN_BYTES = 32  # 256 位随机凭据
_TOKEN_PATTERN = re.compile(r"^[0-9a-f]{64}$")

ALLOWED_NETWORKS = tuple(
    ipaddress.ip_network(net)
    for net in (
        "127.0.0.0/8",
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "169.254.0.0/16",
        "100.64.0.0/10",
        "::1/128",
        "fc00::/7",
        "fe80::/10",
    )
)
TAILSCALE_NETWORK = ipaddress.ip_network("100.64.0.0/10")

# 虚拟网卡（Hyper-V / WSL / VMware / VirtualBox / Docker / 网桥…）的显示名。
# Tailscale 的出口网卡不在此列：那正是出门在外要用的地址。
_VIRTUAL_ADAPTER = re.compile(
    r"bridge|vmnet|vboxnet|virtualbox|vmware|vethernet|hyper-v|docker|wsl|parallels|"
    r"tap-windows|wintun|wireguard|loopback|pseudo|bluetooth",
    re.IGNORECASE,
)

LOCK = threading.RLock()
_cache: dict[str, tuple[tuple[int, int], dict]] = {}


class LanError(Exception):
    """给界面看的一句话错误；``status`` 是建议的 HTTP 状态码。"""

    def __init__(self, message: str, status: int = 400, *, failure: bool = False, retry_after: int = 0, **extra):
        super().__init__(message)
        self.message = message
        self.status = status
        self.failure = failure
        self.retry_after = retry_after
        self.extra = extra


# ---------------------------------------------------------------- 地址与来源判定


def _ip(value) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        return ipaddress.ip_address(str(value or "").strip())
    except ValueError:
        return None


def is_loopback(address) -> bool:
    parsed = _ip(address)
    return bool(parsed and parsed.is_loopback)


def is_allowed_source(address) -> bool:
    """来源地址是否是回环 / 私有网段 / 链路本地 / Tailscale。"""
    parsed = _ip(address)
    if parsed is None:
        return False
    if getattr(parsed, "scope_id", None):
        parsed = type(parsed)(str(parsed).split("%", 1)[0])
    if isinstance(parsed, ipaddress.IPv6Address) and parsed.ipv4_mapped is not None:
        parsed = parsed.ipv4_mapped
    return any(parsed.version == network.version and parsed in network for network in ALLOWED_NETWORKS)


def _split_host_port(host_header: str) -> tuple[str, str | None]:
    """拆出 (主机名, 端口)；端口缺省返回 None，写法不像端口时返回空串。"""
    host = (host_header or "").strip().lower()
    if not host:
        return "", None
    if host.startswith("["):
        end = host.find("]")
        if end < 0:
            return host, ""
        name, rest = host[1:end], host[end + 1 :]
        if not rest:
            return name, None
        return name, rest[1:] if rest.startswith(":") else ""
    if host.count(":") == 1:
        name, port = host.split(":", 1)
        return name, port
    if host.count(":") > 1:
        return host, ""
    return host, None


def host_is_allowed(host_header: str) -> bool:
    """Host 头只认 IP 字面量、``localhost`` 与 ``*.ts.net``（防 DNS 重绑定）。"""
    host, port = _split_host_port(host_header)
    if not host or port == "" or (port is not None and (not port.isdigit() or not 0 < int(port) < 65536)):
        return False
    if host == "localhost":
        return True
    if host.endswith(".ts.net") and len(host) > len(".ts.net"):
        return True
    return _ip(host) is not None


# ---------------------------------------------------------------- 适配器枚举与地址


def _adapter_kind(name: str, address: str) -> str | None:
    """给一块网卡定性：``lan`` / ``tailscale`` / ``None``（不广告这个地址）。"""
    parsed = _ip(address)
    if parsed is None or parsed.version != 4:
        return None
    if parsed.is_loopback or parsed.is_link_local or parsed.is_unspecified or parsed.is_multicast:
        return None
    if parsed in TAILSCALE_NETWORK:
        return "tailscale"
    if name and _VIRTUAL_ADAPTER.search(name):
        return None
    return "lan"


def lan_addresses(adapters=None) -> list[dict]:
    """本机可用于局域网访问的 IPv4 地址：局域网在前，Tailscale 在后。"""
    entries = list(adapters) if adapters is not None else _system_adapters()
    seen: set[str] = set()
    found: list[dict] = []
    for entry in entries:
        address = str((entry or {}).get("ip") or "").strip()
        name = str((entry or {}).get("name") or "").strip()
        kind = _adapter_kind(name, address)
        if kind is None or address in seen:
            continue
        seen.add(address)
        found.append({"ip": address, "kind": kind, "name": name})
    found.sort(key=lambda item: (item["kind"] != "lan", int(ipaddress.ip_address(item["ip"]))))
    return found


def _fallback_adapters() -> list[dict]:
    """拿不到网卡清单时的退路：主机名解析 + 默认路由出口地址。"""
    addresses: set[str] = set()
    with contextlib.suppress(OSError):
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            addresses.add(str(info[4][0]))
    with contextlib.suppress(OSError):
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            probe.connect(("10.255.255.255", 1))
            addresses.add(probe.getsockname()[0])
        finally:
            probe.close()
    return [{"ip": ip, "name": ""} for ip in sorted(addresses)]


def _windows_adapters() -> list[dict]:
    """Windows：iphlpapi.GetAdaptersInfo 逐块读 IPv4 网卡（名称来自驱动描述）。"""
    import ctypes
    from ctypes import wintypes

    class IpAddrString(ctypes.Structure):
        pass

    IpAddrString._fields_ = [
        ("Next", ctypes.POINTER(IpAddrString)),
        ("IpAddress", ctypes.c_char * 16),
        ("IpMask", ctypes.c_char * 16),
        ("Context", wintypes.ULONG),
    ]

    class IpAdapterInfo(ctypes.Structure):
        pass

    IpAdapterInfo._fields_ = [
        ("Next", ctypes.POINTER(IpAdapterInfo)),
        ("ComboIndex", wintypes.ULONG),
        ("AdapterName", ctypes.c_char * 260),
        ("Description", ctypes.c_char * 132),
        ("AddressLength", ctypes.c_uint),
        ("Address", ctypes.c_ubyte * 8),
        ("Index", ctypes.c_uint),
        ("Type", ctypes.c_uint),
        ("DhcpEnabled", ctypes.c_uint),
        ("CurrentIpAddress", ctypes.POINTER(IpAddrString)),
        ("IpAddressList", IpAddrString),
        ("GatewayList", IpAddrString),
        ("DhcpServer", IpAddrString),
        ("HaveWins", wintypes.BOOL),
        ("PrimaryWinsServer", IpAddrString),
        ("SecondaryWinsServer", IpAddrString),
        ("LeaseObtained", wintypes.ULONG),
        ("LeaseExpires", wintypes.ULONG),
    ]

    iphlpapi = ctypes.WinDLL("iphlpapi")
    get_adapters_info = iphlpapi.GetAdaptersInfo
    get_adapters_info.argtypes = [ctypes.c_void_p, ctypes.POINTER(wintypes.ULONG)]
    get_adapters_info.restype = wintypes.ULONG

    size = wintypes.ULONG(0)
    first = get_adapters_info(None, ctypes.byref(size))
    if first not in (0, 111):  # NO_ERROR / ERROR_BUFFER_OVERFLOW
        return []
    if size.value == 0:
        return []
    buffer = ctypes.create_string_buffer(size.value)
    if get_adapters_info(ctypes.cast(buffer, ctypes.c_void_p), ctypes.byref(size)) != 0:
        return []

    found: list[dict] = []
    node = ctypes.cast(buffer, ctypes.POINTER(IpAdapterInfo))
    while node:
        adapter = node.contents
        name = adapter.Description.decode("mbcs", errors="replace").strip() or adapter.AdapterName.decode(
            "ascii", errors="replace"
        )
        current = ctypes.cast(ctypes.addressof(adapter.IpAddressList), ctypes.POINTER(IpAddrString))
        while current:
            ip = current.contents.IpAddress.decode("ascii", errors="replace").strip()
            if ip:
                found.append({"ip": ip, "name": name})
            current = current.contents.Next
        node = adapter.Next
    return found


def _system_adapters() -> list[dict]:
    if os.name == "nt":
        try:
            adapters = _windows_adapters()
            if adapters:
                return adapters
        except Exception:  # noqa: BLE001 - 枚举不到就退回通用办法，不能拖垮设置页
            pass
    return _fallback_adapters()


# ---------------------------------------------------------------- 失败节流（同一地址 10 次 / 10 分钟 → 封 10 分钟）


class FailureThrottle:
    """按地址记失败次数；窗口内到上限就封一段时间。内存态，进程重启即清空。"""

    def __init__(
        self,
        *,
        limit: int = THROTTLE_LIMIT,
        window_seconds: int = THROTTLE_WINDOW_SECONDS,
        block_seconds: int = THROTTLE_BLOCK_SECONDS,
        max_entries: int = _THROTTLE_MAX_ENTRIES,
    ):
        self.limit = limit
        self.window_seconds = window_seconds
        self.block_seconds = block_seconds
        self.max_entries = max_entries
        self._failures: dict[str, deque[float]] = {}
        self._blocked_until: dict[str, float] = {}
        self._lock = threading.Lock()

    def wait(self, address: str, *, now: float | None = None) -> int:
        """还要封多少秒；0 表示没封。"""
        now = time.time() if now is None else now
        key = str(address or "")
        with self._lock:
            until = self._blocked_until.get(key)
            if until is None:
                return 0
            if until <= now:
                self._blocked_until.pop(key, None)
                return 0
            return max(1, int(until - now + 0.999))

    def fail(self, address: str, *, now: float | None = None) -> int:
        """记一次失败；返回记完之后还要封多少秒（0 = 没封）。"""
        now = time.time() if now is None else now
        key = str(address or "")
        with self._lock:
            self._prune(now)
            if key not in self._blocked_until and key not in self._failures and len(self._failures) >= self.max_entries:
                # 表满：丢掉最旧的一条，别让内存被随机地址撑大
                oldest = min(self._failures, key=lambda item: self._failures[item][-1] if self._failures[item] else 0.0)
                self._failures.pop(oldest, None)
            bucket = self._failures.setdefault(key, deque())
            bucket.append(now)
            while bucket and now - bucket[0] > self.window_seconds:
                bucket.popleft()
            if len(bucket) >= self.limit:
                self._failures.pop(key, None)
                self._blocked_until[key] = now + self.block_seconds
                return self.block_seconds
            return 0

    def reset(self, address: str | None = None) -> None:
        with self._lock:
            if address is None:
                self._failures.clear()
                self._blocked_until.clear()
            else:
                self._failures.pop(str(address or ""), None)
                self._blocked_until.pop(str(address or ""), None)

    def _prune(self, now: float) -> None:
        for key, until in list(self._blocked_until.items()):
            if until <= now:
                self._blocked_until.pop(key, None)
        for key, bucket in list(self._failures.items()):
            while bucket and now - bucket[0] > self.window_seconds:
                bucket.popleft()
            if not bucket:
                self._failures.pop(key, None)


_THROTTLE = FailureThrottle()


def throttle_wait(address: str, *, now: float | None = None) -> int:
    return _THROTTLE.wait(address, now=now)


def note_failure(address: str, *, now: float | None = None) -> int:
    return _THROTTLE.fail(address, now=now)


def reset_throttle(address: str | None = None) -> None:
    _THROTTLE.reset(address)


def _wait_text(seconds: int) -> str:
    minutes, rest = divmod(max(1, int(seconds)), 60)
    if minutes and rest:
        return f"{minutes} 分 {rest} 秒"
    if minutes:
        return f"{minutes} 分钟"
    return f"{rest} 秒"


# ---------------------------------------------------------------- 状态文件


def state_path() -> Path:
    return Path(settings.DATA_ROOT) / STATE_FILENAME


def _empty_state() -> dict:
    return {
        "version": _STATE_VERSION,
        "enabled": False,
        "whiteboardWriteEnabled": False,
        "tutorEnabled": False,
        "photoEnabled": False,
        "devices": [],
        "pairing": None,
    }


def _clean_state(raw) -> dict:
    state = _empty_state()
    if not isinstance(raw, dict):
        return state
    state["enabled"] = bool(raw.get("enabled"))
    state["whiteboardWriteEnabled"] = bool(raw.get("whiteboardWriteEnabled"))
    state["tutorEnabled"] = raw.get("tutorEnabled") is True
    state["photoEnabled"] = raw.get("photoEnabled") is True
    devices = raw.get("devices")
    if isinstance(devices, list):
        for item in devices:
            if not isinstance(item, dict):
                continue
            device_id = str(item.get("id") or "")
            token_hash = str(item.get("tokenHash") or "")
            if not device_id or not _TOKEN_PATTERN.match(token_hash):
                continue
            state["devices"].append(
                {
                    "id": device_id,
                    "name": str(item.get("name") or "未命名设备")[:DEVICE_NAME_LIMIT],
                    "tokenHash": token_hash,
                    "pairedAt": str(item.get("pairedAt") or ""),
                    "lastSeenAt": str(item.get("lastSeenAt") or ""),
                }
            )
    pairing = raw.get("pairing")
    if isinstance(pairing, dict):
        code = str(pairing.get("code") or "")
        expires = pairing.get("expiresAt")
        failures = pairing.get("failures")
        if re.fullmatch(r"\d{6}", code) and isinstance(expires, (int, float)) and not isinstance(expires, bool):
            state["pairing"] = {
                "code": code,
                "expiresAt": float(expires),
                "failures": int(failures) if isinstance(failures, int) and not isinstance(failures, bool) else 0,
            }
    if not state["enabled"]:
        state["pairing"] = None
    return state


def _read_disk(path: Path) -> dict:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return _empty_state()
    return _clean_state(raw)


def _load() -> dict:
    """读当前状态（带按文件 mtime 的缓存）；返回独立副本，调用方随便改。"""
    path = state_path()
    try:
        stat = path.stat()
        stamp = (stat.st_mtime_ns, stat.st_size)
    except OSError:
        with LOCK:
            _cache.pop(str(path), None)
        return _empty_state()
    with LOCK:
        cached = _cache.get(str(path))
    if cached is not None and cached[0] == stamp:
        return copy.deepcopy(cached[1])
    state = _read_disk(path)
    with LOCK:
        _cache[str(path)] = (stamp, copy.deepcopy(state))
    return state


def _write(state: dict) -> None:
    path = state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    pending = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, prefix=".lan-access-", suffix=".tmp", delete=False
        ) as stream:
            pending = Path(stream.name)
            json.dump(state, stream, ensure_ascii=False, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        with contextlib.suppress(OSError):
            os.chmod(pending, 0o600)
        os.replace(pending, path)
        pending = None
    finally:
        if pending is not None:
            with contextlib.suppress(OSError):
                pending.unlink()
    with LOCK:
        try:
            stat = path.stat()
            _cache[str(path)] = ((stat.st_mtime_ns, stat.st_size), copy.deepcopy(state))
        except OSError:
            _cache.pop(str(path), None)


def _mutate(change):
    """在锁里读最新的盘上状态、改、原子写回。``change(state)`` 的返回值原样带回。"""
    with LOCK:
        path = state_path()
        state = _read_disk(path)
        result = change(state)
        _write(state)
        return result


# ---------------------------------------------------------------- 配对码 / 设备凭据


def _iso(timestamp: float) -> str:
    return datetime.fromtimestamp(timestamp, tz=UTC).isoformat(timespec="seconds")


def _from_iso(text: str) -> float:
    try:
        return datetime.fromisoformat(text).timestamp()
    except (TypeError, ValueError):
        return 0.0


def _new_code() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def _issue_pairing(state: dict, now: float) -> str:
    code = _new_code()
    state["pairing"] = {"code": code, "expiresAt": now + PAIRING_CODE_LIFETIME_SECONDS, "failures": 0}
    return code


def _ensure_pairing(state: dict, now: float) -> str | None:
    """开关开着就保证有一个没过期的配对码；返回（可能新换的）配对码。"""
    if not state.get("enabled"):
        state["pairing"] = None
        return None
    pairing = state.get("pairing")
    if not pairing or pairing["expiresAt"] <= now:
        return _issue_pairing(state, now)
    return pairing["code"]


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _public_device(device: dict) -> dict:
    return {
        "id": device["id"],
        "name": device["name"],
        "pairedAt": device.get("pairedAt") or "",
        "lastSeenAt": device.get("lastSeenAt") or "",
    }


def _public_settings(state: dict, now: float) -> dict:
    pairing = None
    if state.get("enabled") and state.get("pairing"):
        current = state["pairing"]
        pairing = {
            "code": current["code"],
            "remainingSeconds": max(0, int(math.ceil(current["expiresAt"] - now))),
            "remainingAttempts": max(0, PAIRING_CODE_ATTEMPTS - int(current.get("failures") or 0)),
        }
    return {
        "enabled": bool(state.get("enabled")),
        "whiteboardWriteEnabled": bool(state.get("whiteboardWriteEnabled")),
        "tutorEnabled": bool(state.get("tutorEnabled")),
        "photoEnabled": bool(state.get("photoEnabled")),
        "devices": [_public_device(device) for device in state.get("devices", [])],
        "pairing": pairing,
    }


def clean_device_name(raw_name, user_agent: str = "") -> str:
    text = "".join(ch for ch in str(raw_name or "") if ch.isprintable())
    text = " ".join(text.split())
    if len(text) > DEVICE_NAME_LIMIT:
        text = text[:DEVICE_NAME_LIMIT].rstrip()
    return text or guess_device_name(user_agent)


def guess_device_name(user_agent: str = "") -> str:
    agent = str(user_agent or "")
    lower = agent.lower()
    if "ipad" in lower:
        return "iPad"
    if "iphone" in lower:
        return "iPhone"
    if "android" in lower:
        model = re.search(r"Android\s+[\d.]+;\s*([^;)]+?)(?:\s+Build|\))", agent)
        if model and model.group(1).strip() and model.group(1).strip().lower() not in {"k", "wv"}:
            return model.group(1).strip()[:DEVICE_NAME_LIMIT]
        return "Android 设备"
    if "macintosh" in lower or "mac os x" in lower:
        return "Mac"
    if "windows" in lower:
        return "Windows 电脑"
    if "harmonyos" in lower or "huawei" in lower:
        return "华为设备"
    return "未命名设备"


# ---------------------------------------------------------------- 对外操作（视图层调用）


def describe_settings() -> dict:
    """设置页要显示的全部内容（不含地址，地址由视图层拼端口和二维码）。"""
    now = time.time()
    state = _load()
    if state.get("enabled"):
        pairing = state.get("pairing")
        if not pairing or pairing["expiresAt"] <= now:

            def rotate(current):
                if current.get("enabled"):
                    _ensure_pairing(current, now)
                return current

            state = _mutate(rotate)
    return _public_settings(state, now)


def is_enabled() -> bool:
    return bool(_load().get("enabled"))


def is_photo_enabled() -> bool:
    state = _load()
    return bool(state.get("enabled") and state.get("photoEnabled"))


def set_photo(enabled: bool) -> None:
    def apply(state):
        state["photoEnabled"] = enabled and state["enabled"]
        return state

    _mutate(apply)


def is_tutor_enabled() -> bool:
    state = _load()
    return bool(state.get("enabled") and state.get("tutorEnabled"))


def set_tutor(enabled: bool) -> None:
    def apply(state):
        state["tutorEnabled"] = enabled and state["enabled"]
        return state

    _mutate(apply)


def is_whiteboard_write_enabled() -> bool:
    """局域网设备是否获准新建并修改本设备创建的白板（默认关闭，仅只读）。"""
    state = _load()
    return bool(state.get("enabled") and state.get("whiteboardWriteEnabled"))


def set_whiteboard_write(enabled: bool) -> dict:
    """切换局域网手写白板协作开关（设备列表与总开关保持不变）。"""
    now = time.time()
    want = bool(enabled)

    def apply(state):
        state["whiteboardWriteEnabled"] = want
        return state

    return _public_settings(_mutate(apply), now)


def enable() -> dict:
    now = time.time()

    def apply(state):
        state["enabled"] = True
        _ensure_pairing(state, now)
        return state

    return _public_settings(_mutate(apply), now)


def disable() -> dict:
    now = time.time()

    def apply(state):
        state["enabled"] = False
        state["tutorEnabled"] = False
        state["photoEnabled"] = False
        state["pairing"] = None
        return state

    return _public_settings(_mutate(apply), now)


def refresh_pairing_code() -> dict:
    now = time.time()

    def apply(state):
        if state.get("enabled"):
            _issue_pairing(state, now)
        return state

    result = _mutate(apply)
    if not result.get("enabled"):
        raise LanError("电脑端还没有开启局域网访问。", 409)
    return _public_settings(result, now)


def revoke_device(device_id: str) -> dict:
    """移除一台已配对设备（设备表里没有这个编号也不报错，幂等地返回当前列表）。"""
    now = time.time()
    target = str(device_id or "")

    def apply(state):
        state["devices"] = [device for device in state.get("devices", []) if device["id"] != target]
        return state

    return _public_settings(_mutate(apply), now)


def pair(raw_code, raw_name="", *, ip: str = "", user_agent: str = "", now: float | None = None) -> dict:
    """用配对码换一张设备凭据。成功返回 ``{"token", "name", "device"}``。"""
    now = time.time() if now is None else now
    wait = throttle_wait(ip, now=now)
    if wait:
        raise LanError(f"尝试次数过多，请 {_wait_text(wait)}后再试。", 429, retry_after=wait)
    code = re.sub(r"\s+", "", str(raw_code or ""))
    if not re.fullmatch(r"\d{6}", code):
        raise LanError("请输入电脑上显示的 6 位数字配对码。", 400)
    name = clean_device_name(raw_name, user_agent)

    def apply(state):
        if not state.get("enabled"):
            return LanError("电脑端没有开启局域网访问，请先在电脑上打开开关。", 403)
        pairing = state.get("pairing")
        if not pairing:
            _ensure_pairing(state, now)
            return LanError("配对码已失效，电脑上已换了新码，请看电脑屏幕。", 400, failure=True)
        if pairing["expiresAt"] <= now:
            _issue_pairing(state, now)
            return LanError("配对码已过期，电脑上已换了新码，请看电脑屏幕。", 400, failure=True)
        if not hmac.compare_digest(str(pairing["code"]), code):
            pairing["failures"] = int(pairing.get("failures") or 0) + 1
            if pairing["failures"] >= PAIRING_CODE_ATTEMPTS:
                _issue_pairing(state, now)
                return LanError("配对码连续输错 5 次，电脑上已自动换了一个新码，请看电脑屏幕。", 400, failure=True)
            left = PAIRING_CODE_ATTEMPTS - pairing["failures"]
            return LanError(f"配对码不正确，还可以再试 {left} 次。", 400, failure=True)
        if len(state.get("devices", [])) >= MAX_DEVICES:
            return LanError("已配对设备已达上限，请先在电脑上移除不用的设备。", 409)
        token = secrets.token_hex(TOKEN_BYTES)
        device = {
            "id": uuid.uuid4().hex[:16],
            "name": name,
            "tokenHash": _token_hash(token),
            "pairedAt": _iso(now),
            "lastSeenAt": _iso(now),
        }
        state.setdefault("devices", []).append(device)
        # 一次性：用掉就换，下一个设备要输电脑屏幕上的新码
        _issue_pairing(state, now)
        return {"token": token, "name": name, "device": _public_device(device)}

    outcome = _mutate(apply)
    if isinstance(outcome, LanError):
        _raise_pair_failure(outcome, ip, now)
    return outcome


def _raise_pair_failure(error: LanError, ip: str, now: float):
    if error.failure:
        note_failure(ip, now=now)
    raise error


def authenticate(token, *, now: float | None = None) -> dict | None:
    """凭据对得上就返回设备信息（顺手更新「最近在线」），否则 ``None``。"""
    if not isinstance(token, str) or not _TOKEN_PATTERN.match(token):
        return None
    now = time.time() if now is None else now
    state = _load()
    if not state.get("enabled"):
        return None
    digest = _token_hash(token)
    matched = None
    for device in state.get("devices", []):
        if hmac.compare_digest(device.get("tokenHash", ""), digest):
            matched = device
    if matched is None:
        return None
    if now - _from_iso(matched.get("lastSeenAt") or "") < _LAST_SEEN_TOUCH_SECONDS:
        return _public_device(matched)

    def touch(current):
        for device in current.get("devices", []):
            if device["id"] == matched["id"]:
                device["lastSeenAt"] = _iso(now)
                return _public_device(device)
        return _public_device(matched)

    return _mutate(touch)


# ---------------------------------------------------------------- 局域网接口白名单


_UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
_STATIC_PATH = re.compile(r"^/[A-Za-z0-9_./-]+$")
_STATIC_EXT = re.compile(r"\.(?:js|css|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|map)$", re.IGNORECASE)
_LIBRARY_ITEM = re.compile(rf"^/api/library/{_UUID}$")
_LIBRARY_SOLUTION = re.compile(rf"^/api/library/{_UUID}/solution$")
_LIBRARY_IMAGE = re.compile(rf"^/api/library/{_UUID}/(?:figures|question-images)/[A-Za-z0-9_.-]+$")
_LIBRARY_SOLUTION_IMAGE = re.compile(rf"^/api/library/{_UUID}/solution-images/{_UUID}$")
_LIBRARY_EVIDENCE = re.compile(rf"^/api/library/{_UUID}/evidence/[A-Za-z0-9_.-]+$")
_DOCUMENT_PAGE = re.compile(rf"^/api/documents/{_UUID}/pages/\d+/preview$")
_DRAFT_ITEM = re.compile(rf"^/api/library/drafts/{_UUID}$")
_WHITEBOARD_ITEM = re.compile(rf"^/api/whiteboards/{_UUID}$")
_WHITEBOARD_PREVIEW = re.compile(rf"^/api/whiteboards/{_UUID}/preview\.png$")

#: 免凭据就能打开的路径（静态配对页）
PUBLIC_PATHS = frozenset({"/pair", "/lan/app.webmanifest", "/lan/icon-192.png", "/lan/icon-512.png"})
#: 免凭据就能调用的接口
PUBLIC_API = frozenset({("POST", "/api/lan/pair")})


#: 禁止局域网设备拉取的本机伴学 / 监控静态资源（避免被静态扩展名通配放行）
_DENIED_LAN_STATIC = frozenset(
    {
        "/whiteboard-monitor.js",
        "/whiteboard-monitor.css",
        "/static/companion-plugin-settings.js",
        "/static/companion-plugin-settings.css",
    }
)


def is_public(method: str, path: str) -> bool:
    method = (method or "").upper()
    path = path or "/"
    if path in PUBLIC_PATHS and method in {"GET", "HEAD"}:
        return True
    return (method, path) in PUBLIC_API


def is_whiteboard_delete_path(method: str, path: str) -> bool:
    return (method or "").upper() == "DELETE" and bool(_WHITEBOARD_ITEM.match(path or "/"))


def is_whiteboard_write_path(method: str, path: str) -> bool:
    method = (method or "").upper()
    path = path or "/"
    return (method == "POST" and path == "/api/whiteboards") or (
        method in {"PUT", "PATCH"} and bool(_WHITEBOARD_ITEM.match(path))
    )


def request_allowed(method: str, path: str, *, whiteboard_write: bool = False) -> bool:
    """已配对的局域网设备能做什么：看题库、搜题、勾选、组卷、导出 Word / PDF，以及按授权访问白板。

    - 白板默认只读（可查看与投射），仅在 ``whiteboard_write=True`` 时允许新建与修改本设备创建的白板；
    - 删除任何白板始终仅限电脑端；
    - 设置、凭据、更新、备份、剪贴板、AI 答题、白板 AI 伴学、思考档案与监控页面一律不在名单里。
    """
    method = (method or "").upper()
    path = path or "/"
    if path in _DENIED_LAN_STATIC:
        return False
    if method in {"GET", "HEAD"}:
        # 题库工作台（Eagle 现代视图）及它的排版预览 iframe、手写白板；/library 经典页早已废弃，不再对局域网开放
        if path in {"/eagle", "/eagle/", "/eagle-print-preview.html", "/whiteboard", "/whiteboard/"}:
            return True
        if not path.startswith("/api/") and _STATIC_PATH.match(path) and ".." not in path and _STATIC_EXT.search(path):
            return True
        if path in {
            "/api/health",
            "/api/library",
            "/api/library/folders",
            "/api/library/tags",
            "/api/library/tag-groups",
            "/api/papers",
            "/api/sync/revision",
            "/api/lan/device",
            "/api/whiteboards",
        }:
            return True
        if path in {"/api/library/drafts"} or _DRAFT_ITEM.match(path):
            return True
        return any(
            pattern.match(path)
            for pattern in (
                _LIBRARY_ITEM,
                _LIBRARY_SOLUTION,
                _LIBRARY_IMAGE,
                _LIBRARY_SOLUTION_IMAGE,
                _LIBRARY_EVIDENCE,
                _DOCUMENT_PAGE,
                _WHITEBOARD_ITEM,
                _WHITEBOARD_PREVIEW,
            )
        )
    if method == "POST" and path == "/api/lan/photo":
        return is_photo_enabled()
    if method == "POST" and path == "/api/lan/tutor":
        return is_tutor_enabled()
    if method in {"POST", "PUT", "PATCH", "DELETE"}:
        if path in {"/api/library/batch", "/api/library/export-docx", "/api/library/export-pdf", "/api/library/drafts"}:
            return True
        # 白板：删除始终仅限电脑端；新建与保存仅在显式开启「手写协作」后放行（视图层还会校验归属）
        if is_whiteboard_delete_path(method, path):
            return False
        if is_whiteboard_write_path(method, path):
            return bool(whiteboard_write)
        return bool(_DRAFT_ITEM.match(path))
    return False
