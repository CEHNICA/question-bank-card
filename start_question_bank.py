"""启动题有据：准备本地环境，读取已加密保存的凭据，启动网页和后台工作者。"""

from __future__ import annotations

import contextlib
import ctypes
import getpass
import hashlib
import json
import os
import re
import secrets
import shutil
import socket
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
import webbrowser
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from credential_store import (
    DEFAULT_MODEL_PREFERENCES,
    ENGINE_NAMES,
    MODEL_ENVIRONMENT_KEYS,
    CredentialStoreError,
    credential_path,
    credential_pool,
    load_credentials,
    load_model_preferences,
    model_preference_environment,
    provider_catalog,
    save_credentials,
)

FROZEN = bool(getattr(sys, "frozen", False))
RESOURCE_ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent)).resolve()
PROGRAM_ROOT = Path(sys.executable).resolve().parent if FROZEN else RESOURCE_ROOT
ROOT = RESOURCE_ROOT
BACKEND = RESOURCE_ROOT / "backend"
FRONTEND = RESOURCE_ROOT / "frontend"
_local_app_data = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
USER_ROOT = Path(os.environ.get("QB_USER_ROOT", _local_app_data / "QuestionBankCard" if FROZEN else BACKEND)).resolve()
INTAKE_PREVIEW = not FROZEN and "--intake-preview" in sys.argv
if INTAKE_PREVIEW:
    USER_ROOT = _local_app_data / "TiYouJuIntakePreview"
DATABASE = USER_ROOT / "db.sqlite3"
DATA_ROOT = USER_ROOT / "data"
PLUGINS_ROOT = USER_ROOT / "plugins"
VENV = BACKEND / ".venv"
PYTHON = Path(sys.executable) if FROZEN else VENV / "Scripts" / "python.exe"
REQUIREMENTS = BACKEND / "requirements.txt"
LOCK_REQUIREMENTS = BACKEND / "requirements.lock.txt"
INSTALL_MARKER = VENV / ".card-requirements.sha256"
RUNTIME = USER_ROOT / "runtime"
INSTANCE_FILE = RUNTIME / "instance.json"
MIGRATION_MARKER = RUNTIME / ".migration-schema.sha256"
BACKUPS = USER_ROOT / "backups"
PREFERRED_PORT = 8876 if INTAKE_PREVIEW else 8768
# service -> (singular secret, JSON pool secret, configured flag, pool size), for
# MinerU and every reading service in backend/core/provider_catalog.py.
POOL_ENVIRONMENT_NAMES = {
    service: (single, pool, f"QB_{service.upper()}_CONFIGURED", f"QB_{service.upper()}_POOL_SIZE")
    for service, (pool, single) in provider_catalog.environment_names().items()
}
SECRET_NAMES = {
    name
    for legacy_name, pool_name, _configured_name, _size_name in POOL_ENVIRONMENT_NAMES.values()
    for name in (legacy_name, pool_name)
}
CREDENTIAL_STATUS_NAMES = {
    name
    for service in provider_catalog.ALL_SERVICES
    for name in (f"QB_{service.upper()}_CONFIGURED", f"QB_{service.upper()}_POOL_SIZE")
}
# A start-up estimate of simultaneous requests one account may carry
# (backend/core/account_pool.DEFAULT_ACCOUNT_CONCURRENCY).  MiniMax really
# follows the membership chosen in Settings; the worker raises its reading
# threads to the accounts' ceiling.  QB_<PROVIDER>_ACCOUNT_CONCURRENCY overrides.
ACCOUNT_CONCURRENCY_DEFAULTS = {key: spec["concurrency"][1] for key, spec in provider_catalog.VISION.items()}
MAX_PARALLEL_CARDS = 16
MODEL_PROVIDER_BY_ENGINE = dict(provider_catalog.ENGINES)
STAGED_DELETE_NAME = re.compile(
    r"^\.deleting-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-[0-9a-f]{32}$",
    re.IGNORECASE,
)
STAGED_UPLOAD_NAME = re.compile(
    r"^\.uploading-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-[0-9a-f]{32}$",
    re.IGNORECASE,
)
STAGED_SPLIT_NAME = re.compile(
    r"^\.splitting-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-[0-9a-f]{32}$",
    re.IGNORECASE,
)


def _child_environment(
    source: dict[str, str] | None = None, *, keep_secrets: bool = False
) -> dict[str, str]:
    """Build a deterministic UTF-8 child environment without leaking API keys by default."""
    environment = dict(os.environ if source is None else source)
    if not keep_secrets:
        environment = {key: value for key, value in environment.items() if key.upper() not in SECRET_NAMES}
    environment.update({
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUTF8": "1",
        "QB_DATABASE": str(DATABASE),
        "QB_DATA_ROOT": str(DATA_ROOT),
        "QB_FRONTEND_ROOT": str(FRONTEND),
        # Both child processes know only where the DPAPI file lives.  The web
        # process receives no secret environment variables; the worker reloads
        # the encrypted file only between tasks.
        "QB_CREDENTIAL_FILE": str(credential_path().resolve()),
        "QB_CREDENTIAL_HOT_RELOAD": "1",
    })
    return environment


def _worker_credential_environment(
    base: dict[str, str], pools: dict[str, list[str]],
) -> dict[str, str]:
    """Add compact account pools only to the worker environment.

    Singular variables intentionally remain as the first account for older
    backend code. Pool JSON never enters command arguments or the web process.
    """

    environment = dict(base)
    for service, (legacy_name, pool_name, _configured_name, _size_name) in POOL_ENVIRONMENT_NAMES.items():
        accounts = pools.get(service, [])
        if accounts:
            environment[legacy_name] = accounts[0]
            environment[pool_name] = json.dumps(accounts, ensure_ascii=True, separators=(",", ":"))
    return environment


def _credential_status_environment(pools: dict[str, list[str]]) -> dict[str, str]:
    """为网页进程生成全部服务（切题/识图/解题）的非涉密可用状态与数量快照。"""

    result: dict[str, str] = {}
    for service in provider_catalog.ALL_SERVICES:
        count = len(pools.get(service, []))
        result[f"QB_{service.upper()}_CONFIGURED"] = "1" if count else "0"
        result[f"QB_{service.upper()}_POOL_SIZE"] = str(count)
    return result


def _effective_primary(preferences: dict[str, str], pools: dict[str, list[str]]) -> str | None:
    """The service that will read first (readers.primary_engine's rule): the
    chosen one if it has a key, else the first in PRIMARY_ORDER that has one.
    None in AI-assistant mode or when no reading service has a key."""
    choice = preferences.get("primary_engine", DEFAULT_MODEL_PREFERENCES["primary_engine"])
    if choice == provider_catalog.ASSISTANT_ENGINE:
        return None
    chosen = MODEL_PROVIDER_BY_ENGINE.get(choice)
    if chosen and pools.get(chosen):
        return chosen
    return next((provider for provider in provider_catalog.PRIMARY_ORDER if pools.get(provider)), None)


def _parallel_environment(
    source: dict[str, str],
    pools: dict[str, list[str]],
    preferences: dict[str, str],
) -> dict[str, str]:
    """Choose reader concurrency from the accounts that can actually serve.

    A user-supplied value is honoured only when it is an integer from 1 to 16
    (and is then marked explicit so the worker never raises it).  Otherwise
    concurrency is the sum, over the distinct providers serving the selected
    primary/checker/arbiter roles, of accounts x per-account concurrency.  The
    worker and web process receive only the resulting non-secret number.
    """

    raw = str(source.get("QB_PARALLEL", "")).strip()
    try:
        explicit = int(raw)
    except (TypeError, ValueError):
        explicit = 0
    if 1 <= explicit <= MAX_PARALLEL_CARDS:
        return {"QB_PARALLEL": str(explicit), "QB_PARALLEL_EXPLICIT": "1"}

    primary = _effective_primary(preferences, pools) or "minimax"
    providers = {primary} if pools.get(primary) else set()

    checker_choice = preferences.get(
        "checker_engine", DEFAULT_MODEL_PREFERENCES["checker_engine"],
    )
    if checker_choice == "auto":
        checker = next(
            (
                provider for provider in provider_catalog.CHECKER_ORDER
                if provider != primary and pools.get(provider)
            ),
            primary,
        )
    else:
        checker = MODEL_PROVIDER_BY_ENGINE.get(checker_choice, primary)
    if pools.get(checker):
        providers.add(checker)

    arbiter_choice = preferences.get(
        "arbiter_engine", DEFAULT_MODEL_PREFERENCES["arbiter_engine"],
    )
    if arbiter_choice == "checker":
        arbiter = checker
    elif arbiter_choice == "primary":
        arbiter = primary
    else:
        arbiter = MODEL_PROVIDER_BY_ENGINE.get(arbiter_choice, primary)
    if pools.get(arbiter):
        providers.add(arbiter)

    def per_account(provider: str) -> int:
        default = ACCOUNT_CONCURRENCY_DEFAULTS.get(provider, 1)
        try:
            value = int(str(source.get(f"QB_{provider.upper()}_ACCOUNT_CONCURRENCY", "")).strip() or default)
        except (TypeError, ValueError):
            value = default
        return max(1, min(8, value))

    automatic = sum(len(pools.get(provider, [])) * per_account(provider) for provider in providers)
    return {"QB_PARALLEL": str(max(1, min(MAX_PARALLEL_CARDS, automatic))), "QB_PARALLEL_EXPLICIT": "0"}


def _service_command(role: str, *extra: str) -> list[str]:
    """Return a Django command for source mode or the self-contained desktop build."""
    if FROZEN:
        return [str(sys.executable), "--internal-role", role, *extra]
    return [str(PYTHON), "manage.py", role, *extra]


class _BasicLimit(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_longlong),
        ("PerJobUserTimeLimit", ctypes.c_longlong),
        ("LimitFlags", ctypes.c_uint32),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", ctypes.c_uint32),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", ctypes.c_uint32),
        ("SchedulingClass", ctypes.c_uint32),
    ]


class _IoCounters(ctypes.Structure):
    _fields_ = [(name, ctypes.c_uint64) for name in (
        "ReadOperationCount", "WriteOperationCount", "OtherOperationCount",
        "ReadTransferCount", "WriteTransferCount", "OtherTransferCount",
    )]


class _ExtendedLimit(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", _BasicLimit),
        ("IoInfo", _IoCounters),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


class ChildJob:
    """Windows kills all assigned children if this launcher closes unexpectedly."""

    def __init__(self) -> None:
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p]
        kernel.CreateJobObjectW.restype = ctypes.c_void_p
        kernel.SetInformationJobObject.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
        kernel.SetInformationJobObject.restype = ctypes.c_int
        kernel.AssignProcessToJobObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        kernel.AssignProcessToJobObject.restype = ctypes.c_int
        kernel.CloseHandle.argtypes = [ctypes.c_void_p]
        kernel.CloseHandle.restype = ctypes.c_int
        self.kernel = kernel
        self.handle = kernel.CreateJobObjectW(None, None)
        if not self.handle:
            raise ctypes.WinError(ctypes.get_last_error())
        limits = _ExtendedLimit()
        # 普通后台进程仍随窗口退出而清理；更新安装器显式申请 BREAKAWAY
        # 时必须能脱离，否则它结束旧窗口后也会被这个 Job 一起结束。
        limits.BasicLimitInformation.LimitFlags = 0x2000 | 0x800  # KILL_ON_JOB_CLOSE | BREAKAWAY_OK
        if not kernel.SetInformationJobObject(self.handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
            error = ctypes.WinError(ctypes.get_last_error())
            self.close()
            raise error

    def add(self, process: subprocess.Popen) -> None:
        if not self.kernel.AssignProcessToJobObject(self.handle, process._handle):
            raise ctypes.WinError(ctypes.get_last_error())

    def close(self) -> None:
        if self.handle:
            self.kernel.CloseHandle(self.handle)
            self.handle = None


class InstanceMutex:
    """Prevent two launchers for this exact data directory from starting concurrently."""

    ERROR_ALREADY_EXISTS = 183

    def __init__(self) -> None:
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
        kernel.CreateMutexW.restype = ctypes.c_void_p
        kernel.CloseHandle.argtypes = [ctypes.c_void_p]
        kernel.CloseHandle.restype = ctypes.c_int
        digest = hashlib.sha256(str(USER_ROOT).lower().encode("utf-8")).hexdigest()[:20]
        ctypes.set_last_error(0)
        handle = kernel.CreateMutexW(None, False, f"Local\\QuestionBankCard-{digest}")
        if not handle:
            raise ctypes.WinError(ctypes.get_last_error())
        self.kernel = kernel
        self.handle = handle
        self.acquired = ctypes.get_last_error() != self.ERROR_ALREADY_EXISTS
        if not self.acquired:
            self.close()

    def close(self) -> None:
        if self.handle:
            self.kernel.CloseHandle(self.handle)
            self.handle = None


def _run_step(args: list[str], label: str) -> None:
    print(label, flush=True)
    setup_env = _child_environment()
    if FROZEN:
        RUNTIME.mkdir(parents=True, exist_ok=True)
        setup_env["QB_INTERNAL_LOG"] = str(RUNTIME / "setup.log")
    result = subprocess.run(
        args,
        cwd=PROGRAM_ROOT if FROZEN else BACKEND,
        env=setup_env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        errors="replace",
    )
    if result.returncode:
        raise RuntimeError(f"{label}失败：\n{result.stdout[-1800:]}")


def _prepare() -> None:
    USER_ROOT.mkdir(parents=True, exist_ok=True)
    DATA_ROOT.mkdir(parents=True, exist_ok=True)
    RUNTIME.mkdir(parents=True, exist_ok=True)
    if not FROZEN:
        if not PYTHON.is_file():
            _run_step([sys.executable, "-m", "venv", str(VENV)], "首次建立运行环境")
        install_file = LOCK_REQUIREMENTS if LOCK_REQUIREMENTS.is_file() else REQUIREMENTS
        current_hash = hashlib.sha256(install_file.read_bytes()).hexdigest()
        previous_hash = INSTALL_MARKER.read_text(encoding="ascii").strip() if INSTALL_MARKER.is_file() else ""
        if current_hash != previous_hash:
            _run_step([str(PYTHON), "-m", "pip", "install", "-r", str(install_file)], "安装已验证版本的组件")
            INSTALL_MARKER.write_text(current_hash, encoding="ascii")
    migration_hash = _migration_fingerprint()
    previous_migration_hash = MIGRATION_MARKER.read_text(encoding="ascii").strip() if MIGRATION_MARKER.is_file() else ""
    # 迁移没变、库里也已经记过：再起一个完整进程跑 migrate 纯属让老师多等一两秒。
    if migration_hash != previous_migration_hash or not _migrations_already_applied():
        # 真要动库就先留一份可回退的备份（首次安装还没有库时这里直接跳过）。
        _backup_database_before_migrate(migration_hash)
        _run_step(_service_command("migrate", "--noinput"), "检查本地数据")
    RUNTIME.mkdir(parents=True, exist_ok=True)
    MIGRATION_MARKER.write_text(migration_hash, encoding="ascii")
    _reconcile_staged_storage()
    _relocate_local_paths()
    _audit_and_recover_database_wal()


def _audit_and_recover_database_wal() -> None:
    """启动时审计主库文件身份，并在存在上次异常残留 WAL 时先温和合入主库。"""
    if not DATABASE.is_file():
        return
    wal_path = Path(f"{DATABASE}-wal")
    wal_size = wal_path.stat().st_size if wal_path.is_file() else 0
    try:
        st = DATABASE.stat()
        print(
            f"数据库身份核验：path={DATABASE} size={st.st_size} ino={st.st_ino} wal_bytes={wal_size}",
            flush=True,
        )
    except OSError:
        pass
    if wal_size <= 0:
        return
    try:
        with contextlib.closing(sqlite3.connect(DATABASE, timeout=5.0)) as conn:
            conn.execute("PRAGMA busy_timeout=5000")
            row = conn.execute("PRAGMA wal_checkpoint(PASSIVE)").fetchone()
            after_size = wal_path.stat().st_size if wal_path.is_file() else 0
            print(
                f"启动 WAL 恢复：checkpoint(PASSIVE)={row} wal_bytes {wal_size} -> {after_size}",
                flush=True,
            )
    except sqlite3.Error as exc:
        print(f"启动 WAL 恢复跳过（将由 SQLite 自动重放）：{exc}", flush=True)


def _request_graceful_checkpoint(url: str | None, shutdown_token: str) -> bool:
    """在强停子进程前通知本机 runserver 执行 WAL TRUNCATE checkpoint 并释放连接。"""
    if not url or not shutdown_token:
        return False
    req = urllib.request.Request(
        url.rstrip("/") + "/api/internal/checkpoint",
        data=b"{}",
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-Tiyouju-Shutdown-Token": shutdown_token,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=2.5) as resp:
            body = json.loads(resp.read(4096).decode("utf-8", errors="replace"))
            ok = bool(body.get("ok"))
            print(
                f"优雅停机前主库刷盘：ok={ok} mode={body.get('mode')} "
                f"log={body.get('log_frames')} ckpt={body.get('checkpointed_frames')}",
                flush=True,
            )
            return ok
    except (urllib.error.URLError, TimeoutError, ValueError, OSError) as exc:
        print(f"优雅停机前主库刷盘未响应（将在子进程退出后兜底合并 WAL）：{exc}", flush=True)
        return False


def _finalize_database_checkpoint(db_path: Path = DATABASE) -> None:
    """在所有子进程退出后执行兜底 WAL TRUNCATE checkpoint，确保单文件 db.sqlite3 完整最新。"""
    if not db_path.is_file():
        return
    wal_path = Path(f"{db_path}-wal")
    wal_before = wal_path.stat().st_size if wal_path.is_file() else 0
    try:
        with contextlib.closing(sqlite3.connect(db_path, timeout=5.0)) as conn:
            conn.execute("PRAGMA busy_timeout=5000")
            row = conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        wal_after = wal_path.stat().st_size if wal_path.is_file() else 0
        print(
            f"退出收尾 WAL 合并：checkpoint(TRUNCATE)={row} wal_bytes {wal_before} -> {wal_after}",
            flush=True,
        )
    except sqlite3.Error as exc:
        print(f"退出收尾 WAL 合并未完成（已保留安全 WAL 文件）：{exc}", flush=True)


def _reconcile_staged_storage() -> tuple[int, int]:
    """按数据库状态恢复或清理上传、拆分、删除流程留下的暂存目录。"""
    if not DATA_ROOT.is_dir() or not DATABASE.is_file():
        return 0, 0
    try:
        with contextlib.closing(sqlite3.connect(f"file:{DATABASE.as_posix()}?mode=ro", uri=True)) as connection:
            paper_ids = {str(uuid.UUID(str(row[0]))) for row in connection.execute("SELECT id FROM core_paper")}
    except (sqlite3.Error, ValueError):
        # 数据库状态不明确时不碰任何暂存文件，避免把仍有记录的原卷误删。
        return 0, 0

    restored = removed = 0
    staged_paths = [
        *DATA_ROOT.glob(".deleting-*"),
        *DATA_ROOT.glob(".uploading-*"),
        *DATA_ROOT.glob(".splitting-*"),
    ]
    for staged in sorted(staged_paths):
        match = (
            STAGED_DELETE_NAME.fullmatch(staged.name)
            or STAGED_UPLOAD_NAME.fullmatch(staged.name)
            or STAGED_SPLIT_NAME.fullmatch(staged.name)
        )
        if match is None or staged.is_symlink() or not staged.is_dir():
            continue
        paper_id = str(uuid.UUID(match.group(1)))
        canonical = DATA_ROOT / paper_id
        if paper_id in paper_ids:
            if canonical.exists():
                continue
            try:
                staged.replace(canonical)
            except OSError:
                continue
            restored += 1
        else:
            try:
                shutil.rmtree(staged)
            except OSError:
                continue
            removed += 1
    if restored or removed:
        print(f"恢复未完成的任务文件操作：还原 {restored} 项，清理 {removed} 项", flush=True)
    return restored, removed


def _migration_fingerprint() -> str:
    digest = hashlib.sha256()
    migration_root = BACKEND / "core" / "migrations"
    for path in sorted(migration_root.glob("[0-9]*.py")):
        digest.update(path.name.encode("utf-8"))
        digest.update(path.read_bytes())
    return digest.hexdigest()


def _migration_names() -> set[str]:
    """本版本自带的迁移，例如 core.0001_initial。"""
    root = BACKEND / "core" / "migrations"
    return {f"core.{path.stem}" for path in root.glob("[0-9]*.py")}


def _migrations_already_applied() -> bool:
    """数据库里是否已经记录过本版本的全部迁移。

    只跳过「确实不用做任何事」的那一次 migrate 进程。换过题库、从旧备份还原、
    上次迁移中途失败，都会在这里对不上，于是照常启动 migrate 去补齐。
    """
    expected = _migration_names()
    if not expected or not DATABASE.is_file():
        return False
    try:
        with contextlib.closing(sqlite3.connect(f"file:{DATABASE.as_posix()}?mode=ro", uri=True)) as connection:
            applied = {f"{app}.{name}" for app, name in connection.execute("SELECT app, name FROM django_migrations")}
    except sqlite3.Error:
        # 表还没建、库被锁或文件坏了：不猜，交给 migrate 自己判断。
        return False
    return expected <= applied


def _configure_lan_environment(web_env: dict[str, str], port: int) -> None:
    """Both launchers use dynamic listeners, gated by the saved LAN switch."""
    web_env["QB_SERVER_PORT"] = str(port)
    mode = web_env.get("QB_LAN", os.environ.get("QB_LAN", "1")).strip().lower()
    web_env["QB_LAN_DYNAMIC"] = "0" if mode in {"0", "false", "off"} else "1"


def _runserver_command(port: int) -> list[str]:
    """桌面版启动参数。

    冻结版每次启动都先把 Django 的整套系统检查跑一遍（约 1.5 秒），而窗口在
    等这几十道检查跑完才出来。检查本身由测试与发布流水线保证；源码模式仍然
    保留检查，方便开发时立刻看到配置错误。
    """
    args = ["runserver", f"127.0.0.1:{port}", "--noreload"]
    # 默认仅监听本机回环地址，确保局域网访问关闭时 OS 内核层零非回环暴露。
    # 用户在设置页开启局域网访问后，由 backend/core/lan_server.py 按需绑定真实局域网 / Tailscale 网卡。
    if FROZEN:
        args.append("--skip-checks")
    return args


def _backup_database_before_migrate(migration_hash: str) -> Path | None:
    """Create a verified SQLite backup before a new migration set is applied."""
    database = DATABASE
    if not database.is_file():
        return None
    BACKUPS.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    target = BACKUPS / f"pre-migrate-{stamp}-{migration_hash[:8]}.sqlite3"
    with contextlib.closing(sqlite3.connect(f"file:{database.as_posix()}?mode=ro", uri=True)) as source, \
            contextlib.closing(sqlite3.connect(target)) as output:
        source.backup(output)
    with contextlib.closing(sqlite3.connect(target)) as check:
        if check.execute("PRAGMA quick_check").fetchone() != ("ok",):
            target.unlink(missing_ok=True)
            raise RuntimeError("升级前数据库备份校验失败，已停止迁移")
    old_snapshots = sorted(BACKUPS.glob("pre-migrate-*.sqlite3"), key=lambda p: p.stat().st_mtime, reverse=True)
    for stale in old_snapshots[3:]:
        stale.unlink(missing_ok=True)
    print(f"升级前数据库备份：{target}", flush=True)
    return target


def _relocate_local_paths() -> None:
    """整个目录被复制或移动后，把数据库里记录的文件路径改到新位置。"""
    database = DATABASE
    data_root = DATA_ROOT
    if not database.is_file() or not data_root.is_dir():
        return
    with contextlib.closing(sqlite3.connect(database)) as connection:
        for paper_id, *old_paths in connection.execute(
            "SELECT id, source_path, render_path, zip_path FROM core_paper"
        ).fetchall():
            directory = data_root / str(uuid.UUID(paper_id))
            updated = []
            for old in old_paths:
                candidate = directory / Path(old.replace("\\", "/")).name if old else None
                updated.append(str(candidate) if candidate and candidate.is_file() else old)
            if updated != old_paths:
                connection.execute(
                    "UPDATE core_paper SET source_path=?, render_path=?, zip_path=? WHERE id=?", (*updated, paper_id)
                )
        connection.commit()


def _process_alive(pid: object) -> bool:
    """运行记录里登着的那个进程还在吗。直接问 Windows 内核，不起子进程。

    没有记录、或者记录里没写进程号（旧版本留下的）：按「还活着」处理，只信端口。
    问不到（句柄打不开、拿不到退出码）也一律当作还活着 —— 宁可多连一次，也不能
    因为一次探测失败就把人家好端端的软件判死、重新起一份去抢同一个数据库。
    """
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        return True
    try:
        handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)  # 只查询
        if not handle:
            return False
        try:
            code = ctypes.c_ulong()
            if not ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return True
            return code.value == 259                                 # STILL_ACTIVE
        finally:
            ctypes.windll.kernel32.CloseHandle(handle)
    except Exception:  # noqa: BLE001 - 问不到就别武断
        return True


def _answer_is_ours(url: str, timeout: float = 1.5) -> bool:
    try:
        with urllib.request.urlopen(url + "/api/health", timeout=timeout) as response:
            data = json.loads(response.read(2048))
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return False
    return isinstance(data, dict) and data.get("app") == "question-bank-card"


def _running_instance() -> str | None:
    """已经有一个题有据在运行就直接打开它，避免两套服务抢同一个数据库。

    先信运行记录里登着的那一个，并核对它的进程号还在不在。退出卡住时记录会留在
    原处，而那时服务往往正被半路截断；只按端口去试，就会连到一个刚死或半死的服
    务上，页面直接白掉。

    记录里的人不在了，才退回去试默认端口 —— 那多半是上一次没登记干净留下的。
    """
    record = None
    if INSTANCE_FILE.is_file():
        try:
            record = json.loads(INSTANCE_FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            record = None
    port = record.get("port") if isinstance(record, dict) else None
    if isinstance(port, int) and 1 <= port <= 65535 and _process_alive(record.get("pid")):
        url = f"http://127.0.0.1:{port}"
        if _answer_is_ours(url) or _answer_is_ours(url, timeout=3.0):
            return url
    if INSTANCE_FILE.is_file():
        INSTANCE_FILE.unlink(missing_ok=True)
    if INTAKE_PREVIEW:
        return None
    preferred = f"http://127.0.0.1:{PREFERRED_PORT}"
    return preferred if _answer_is_ours(preferred) else None


def _write_instance(port: int) -> None:
    RUNTIME.mkdir(parents=True, exist_ok=True)
    temporary = INSTANCE_FILE.with_suffix(".tmp")
    temporary.write_text(json.dumps({"pid": os.getpid(), "port": port}, ensure_ascii=False), encoding="utf-8")
    os.replace(temporary, INSTANCE_FILE)


def _clear_instance() -> None:
    try:
        record = json.loads(INSTANCE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    if isinstance(record, dict) and record.get("pid") == os.getpid():
        INSTANCE_FILE.unlink(missing_ok=True)


def _available_port() -> int:
    # 默认主服务仅监听 127.0.0.1；按实际监听地址探测可用端口。
    for candidate in (PREFERRED_PORT, 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            try:
                listener.bind(("127.0.0.1", candidate))
            except OSError:
                continue
            return int(listener.getsockname()[1])
    raise RuntimeError("没有可用的本机端口")


def _ephemeral_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        return int(listener.getsockname()[1])


def _is_companion_plugin_enabled() -> bool:
    """Only auto-start the Companion Sidecar at boot when enabled in plugins/state.json."""
    state_file = DATA_ROOT / "plugins" / "state.json"
    if not state_file.is_file():
        return False
    try:
        parsed = json.loads(state_file.read_text(encoding="utf-8"))
        if isinstance(parsed, dict):
            enabled = parsed.get("enabled")
            if isinstance(enabled, dict):
                return bool(enabled.get("tiyouju-companion", False)) and bool(
                    enabled.get("tiyouju-whiteboard", True)
                )
    except (OSError, ValueError):
        return False
    return False


def _find_companion_sidecar() -> tuple[str, list[str], Path] | None:
    """Locate the optional closed-source Companion Sidecar binary or sibling dev checkout.

    Returns ``(mode, base_command, cwd)`` or ``None`` when running pure open-source mode.
    """
    explicit_exe = str(os.environ.get("TIYOUJU_COMPANION_EXE") or "").strip()
    if explicit_exe:
        exe_path = Path(explicit_exe).resolve()
        if exe_path.is_file():
            return ("binary", [str(exe_path)], exe_path.parent)

    user_plugin_exe = PLUGINS_ROOT / "tiyouju-companion" / "runtime" / "tiyouju-companion.exe"
    if user_plugin_exe.is_file():
        return ("binary", [str(user_plugin_exe)], user_plugin_exe.parent)

    bundled_exe = PROGRAM_ROOT / "companion" / "tiyouju-companion.exe"
    if bundled_exe.is_file():
        return ("binary", [str(bundled_exe)], bundled_exe.parent)

    if FROZEN:
        return None

    use_binary = str(os.environ.get("TIYOUJU_COMPANION_USE_BINARY") or "").strip().lower() in {"1", "true", "yes"}
    explicit_dir = str(os.environ.get("TIYOUJU_COMPANION_DIR") or "").strip()
    candidates = [Path(explicit_dir).resolve()] if explicit_dir else [ROOT.parent / "tiyouju-companion"]
    for repo in candidates:
        if use_binary:
            dev_exe = repo / "dist" / "tiyouju-companion" / "tiyouju-companion.exe"
            if dev_exe.is_file():
                return ("binary", [str(dev_exe)], dev_exe.parent)
        if (repo / "tiyouju_companion" / "__main__.py").is_file() and PYTHON.is_file():
            return ("source", [str(PYTHON), "-m", "tiyouju_companion"], repo)
    return None


def _wait_companion_health(url: str, process: subprocess.Popen, timeout: float = 6.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            return False
        try:
            with urllib.request.urlopen(url + "/health", timeout=0.6) as resp:
                data = json.loads(resp.read(2048))
                if isinstance(data, dict) and data.get("ok"):
                    return True
        except (urllib.error.URLError, TimeoutError, ValueError, OSError):
            pass
        time.sleep(0.1)
    return False


def _start_companion_sidecar(
    base_env: dict[str, str],
    job: ChildJob | None,
    processes: list[subprocess.Popen],
    logs: list[object],
) -> dict[str, str]:
    """Start optional Companion Sidecar (when enabled in plugin state) and return web_env additions."""
    env_additions: dict[str, str] = {"QB_PLUGINS_ROOT": str(PLUGINS_ROOT)}
    external_url = str(os.environ.get("QB_COMPANION_URL") or "").strip().rstrip("/")
    if external_url:
        env_additions["QB_COMPANION_URL"] = external_url
        external_token = str(os.environ.get("QB_COMPANION_TOKEN") or "").strip()
        if external_token:
            env_additions["QB_COMPANION_TOKEN"] = external_token
        return env_additions

    if not _is_companion_plugin_enabled():
        return env_additions

    found = _find_companion_sidecar()
    if found is None:
        return env_additions

    mode, base_cmd, cwd = found
    comp_port = _ephemeral_port()
    token = secrets.token_urlsafe(32)
    comp_data_root = DATA_ROOT / "plugins" / "tiyouju-companion" / "data"
    comp_data_root.mkdir(parents=True, exist_ok=True)
    cmd = [*base_cmd, "--host", "127.0.0.1", "--port", str(comp_port), "--data-root", str(comp_data_root)]
    dev_monitor = str(os.environ.get("TIYOUJU_COMPANION_DEV_MONITOR") or "").strip().lower() in {"1", "true", "yes"}
    if mode == "source" and dev_monitor:
        cmd.append("--dev-monitor")

    RUNTIME.mkdir(parents=True, exist_ok=True)
    log_path = RUNTIME / "companion.log"
    log_stream = log_path.open("ab", buffering=0)
    child_env = {
        k: v
        for k, v in base_env.items()
        if k.upper() not in SECRET_NAMES
    }
    child_env["TIYOUJU_COMPANION_TOKEN"] = token
    child_env["QB_DATA_ROOT"] = str(comp_data_root)
    child_env["TIYOUJU_COMPANION_DATA_ROOT"] = str(comp_data_root)
    try:
        proc = subprocess.Popen(
            cmd,
            cwd=cwd,
            env=child_env,
            stdin=subprocess.DEVNULL,
            stdout=log_stream,
            stderr=subprocess.STDOUT,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
    except Exception:  # noqa: BLE001 - 伴学引擎启动失败不得阻断主题库运行
        log_stream.close()
        return env_additions

    processes.append(proc)
    logs.append(log_stream)
    if job is not None:
        job.add(proc)

    comp_url = f"http://127.0.0.1:{comp_port}"
    if not _wait_companion_health(comp_url, proc):
        print("注意：独立伴学引擎未能按时就绪，白板画布仍可正常使用；详见 runtime/companion.log", flush=True)
        return env_additions
    env_additions["QB_COMPANION_URL"] = comp_url
    env_additions["QB_COMPANION_TOKEN"] = token
    env_additions["QB_COMPANION_PID"] = str(proc.pid)
    return env_additions


def _start(args: list[str], environment: dict[str, str], log_name: str) -> tuple[subprocess.Popen, object]:
    RUNTIME.mkdir(parents=True, exist_ok=True)
    log_path = RUNTIME / log_name
    log_stream = log_path.open("ab", buffering=0)
    child_env = _child_environment(environment, keep_secrets=True)
    if FROZEN:
        child_env["QB_INTERNAL_LOG"] = str(log_path)
    try:
        process = subprocess.Popen(
            _service_command(args[0], *args[1:]),
            cwd=PROGRAM_ROOT if FROZEN else BACKEND,
            env=child_env,
            stdin=subprocess.DEVNULL,
            stdout=log_stream, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW,
        )
        return process, log_stream
    except Exception:
        log_stream.close()
        raise


def _health(url: str, process: subprocess.Popen) -> None:
    """等后台服务起来 —— 这里只等到「能应答」，不再等试卷列表。

    1.26.50：原来这里还会先把 /api/papers 整个跑一遍，窗口才开出来。
    那一次要 13 秒（几千道题的 JSON 字段第一次解析），老师只能对着启动画面干等。
    现在改成：服务一就绪就开窗口，列表在窗口里慢慢加载。
    判定结果会落盘复用（core/verdict_cache.py），第二次打开几乎不用等。
    """
    for _ in range(200):
        if process.poll() is not None:
            raise RuntimeError("网页服务提前退出，请查看 backend/runtime/web.log")
        try:
            with urllib.request.urlopen(url + "/api/health", timeout=1) as response:
                if response.status == 200:
                    return
        except (urllib.error.URLError, TimeoutError):
            pass
        time.sleep(0.15)
    raise RuntimeError("网页服务未能在 30 秒内就绪，请查看 backend/runtime/web.log")


def _mineru_token_validity(token: str) -> bool | None:
    """Leave authorization unverified until a user-requested parsing task.

    Current public docs do not specify a quota or no-task token-check API.
    Do not send credentials to the old, undocumented endpoint or create a
    cloud parsing task merely to test a token. Keep the tri-state contract.
    """
    return None


def _strip_bearer(value: str) -> str:
    value = value.strip()
    return value[7:].strip() if value.lower().startswith("bearer ") else value


def _siliconflow_keys() -> list[str]:
    """Optional reader account pool; never prompted for by the console launcher."""
    try:
        saved = credential_pool(load_credentials(), "siliconflow")
    except CredentialStoreError:
        saved = []
    if saved:
        return saved
    environment_key = os.environ.get("SILICONFLOW_API_KEY", "").strip()
    return [environment_key] if environment_key else []


def _siliconflow_key() -> str:
    """Legacy singular accessor retained for callers outside this package."""
    keys = _siliconflow_keys()
    return keys[0] if keys else ""


def _model_preferences() -> dict[str, str]:
    """Load safe non-secret role choices, falling back for legacy installs."""
    try:
        return load_model_preferences()
    except CredentialStoreError as exc:
        print(exc)
        return dict(DEFAULT_MODEL_PREFERENCES)


def _resolve_credentials() -> tuple[str, str]:
    """Resolve each service separately; saved MiniMax choices override its environment."""
    try:
        saved = load_credentials()
    except CredentialStoreError as exc:
        print(exc)
        saved = {}
    entered: dict[str, object] = {}
    invalid_saved_token = False
    saved_mineru = credential_pool(saved, "mineru")

    environment_token = _strip_bearer(os.environ.get("MINERU_TOKEN", ""))
    if environment_token:
        token, token_source = environment_token, "environment"
        print("已读取环境变量中的 MinerU Token。")
    elif saved_mineru:
        token, token_source = saved_mineru[0], "saved"
        print("已读取当前用户保存的 MinerU 配置。")
    else:
        token = _strip_bearer(getpass.getpass("MinerU API Token（留空仅查看已有资料）："))
        token_source = "manual"
        entered["mineru_token"] = token
        entered["mineru_tokens"] = [token] if token else []

    while token:
        validity = _mineru_token_validity(token)
        if validity is False:
            if token_source == "environment" and saved_mineru:
                print("环境变量中的 MinerU Token 未通过官网验证，正在尝试当前用户保存的值。")
                token = saved_mineru[0]
                token_source = "saved"
                continue
            if token_source == "saved":
                # 只移除明确失效的这一项，继续尝试池中其他账号。
                # 绝不因首项过期而清空整个已保存账号池。
                saved_mineru = [candidate for candidate in saved_mineru if candidate != token]
                if saved_mineru:
                    saved["mineru_token"] = saved_mineru[0]
                    saved["mineru_tokens"] = saved_mineru
                else:
                    saved.pop("mineru_token", None)
                    saved["mineru_tokens"] = []
                invalid_saved_token = True
                if saved_mineru:
                    print("已跳过一个未通过官网验证的 MinerU 账号，正在尝试池中下一个。")
                    token = saved_mineru[0]
                    continue
            print("MinerU Token 未通过官网验证，请隐藏式重新输入。")
            token = _strip_bearer(getpass.getpass("重新输入 MinerU API Token（留空仅查看）："))
            token_source = "manual"
            entered["mineru_token"] = token
            entered["mineru_tokens"] = [token] if token else []
            continue
        if validity is None:
            print("MinerU 当前未公开无任务的 Token 验证接口；已配置但尚未验证，实际识读时会显示服务返回的状态码和错误码。")
        else:
            print("MinerU Token 已通过官网验证。")
        break
    environment_key = os.environ.get("MINIMAX_API_KEY", "").strip().replace("\\_", "_")
    if "minimax_key" in saved:
        minimax_key = str(saved["minimax_key"]).strip().replace("\\_", "_")
        print("已读取当前用户保存的 MiniMax 配置。")
        if environment_key:
            print("已忽略 MINIMAX_API_KEY 环境变量；当前用户保存的 MiniMax 配置优先。")
    elif environment_key:
        print("检测到 MINIMAX_API_KEY 环境变量。为避免使用过期 Key，请明确选择本次使用方式。")
        choice = input("直接回车=隐藏输入新 Key；输入 2=仅本次使用环境变量；输入 3=本次跳过 MiniMax：").strip()
        if choice == "2":
            minimax_key = environment_key
            print("本次使用环境变量中的 MiniMax API Key。")
        elif choice == "3":
            minimax_key = ""
            print("本次跳过 MiniMax。")
        else:
            minimax_key = getpass.getpass("新的 MiniMax API Key（留空则跳过）：").strip().replace("\\_", "_")
            entered["minimax_key"] = minimax_key
            entered["minimax_keys"] = [minimax_key] if minimax_key else []
    else:
        minimax_key = getpass.getpass("MiniMax API Key（留空则跳过）：").strip().replace("\\_", "_")
        entered["minimax_key"] = minimax_key
        entered["minimax_keys"] = [minimax_key] if minimax_key else []

    if invalid_saved_token:
        try:
            save_credentials(saved)
        except CredentialStoreError as exc:
            print(exc)
    if entered:
        answer = input("是否记住本次输入？留空项也会记住为“跳过”（之后可双击“管理题库凭据.cmd”补录）；仅加密保存在当前 Windows 用户下（直接回车=是；输入“否”不保存）：").strip().lower()
        if answer in {"", "是", "y", "yes"}:
            try:
                save_credentials({**saved, **entered})
            except CredentialStoreError as exc:
                print(exc)
                print("本次仍可继续使用已输入的凭据，下次启动需要重新输入。")
            else:
                print("已加密保存。下次启动无需重复输入；可双击“管理题库凭据.cmd”更换或清除。")
    return token, minimax_key


def _resolve_credential_pools() -> tuple[list[str], list[str]]:
    """Run the legacy interactive flow, then expand its selected first accounts.

    The existing prompts remain compatible for users with one account. Pools
    are normally edited in the native configuration dialog.
    """

    token, minimax_key = _resolve_credentials()
    try:
        saved = load_credentials()
    except CredentialStoreError:
        saved = {}

    environment_token = _strip_bearer(os.environ.get("MINERU_TOKEN", ""))
    saved_mineru = credential_pool(saved, "mineru")
    if token and environment_token and token == environment_token:
        mineru_tokens = [token]
    elif token and token in saved_mineru:
        mineru_tokens = [token, *(item for item in saved_mineru if item != token)]
    else:
        mineru_tokens = [token] if token else []

    # The first account was already checked by _resolve_credentials. Validate
    # every additional account without ever printing or returning its value.
    checked_mineru = mineru_tokens[:1]
    additional = mineru_tokens[1:]
    if additional:
        with ThreadPoolExecutor(max_workers=min(8, len(additional))) as executor:
            additional_validity = list(executor.map(_mineru_token_validity, additional))
    else:
        additional_validity = []
    for index, (candidate, validity) in enumerate(zip(additional, additional_validity), start=2):
        if validity is False:
            print(f"已跳过未通过官网验证的第 {index} 个 MinerU 账号。")
            continue
        if validity is None:
            print(f"暂时无法预检第 {index} 个 MinerU 账号；实际上传时仍会由服务端校验。")
        checked_mineru.append(candidate)

    saved_minimax = credential_pool(saved, "minimax")
    if minimax_key and minimax_key in saved_minimax:
        minimax_keys = [minimax_key, *(item for item in saved_minimax if item != minimax_key)]
    else:
        minimax_keys = [minimax_key] if minimax_key else []
    return checked_mineru, minimax_keys


def _saved_credential_pools() -> dict[str, list[str]]:
    """无交互读取全部已保存服务的账号池，以便应用内设置页零延迟展示状态。"""

    try:
        saved = load_credentials()
    except CredentialStoreError as exc:
        # Safe, value-free message from credential_store.  A corrupt file is
        # repaired through the explicitly retained recovery tool.
        print(exc)
        saved = {}
    return {service: credential_pool(saved, service) for service in provider_catalog.ALL_SERVICES}


def main() -> int:
    if os.name != "nt":
        print("此启动器仅支持 Windows。")
        return 1
    if not FROZEN and sys.version_info[:2] != (3, 12):
        print(f"需要 Python 3.12；当前是 {sys.version_info.major}.{sys.version_info.minor}。请安装 Python 3.12 后重试。")
        return 1
    existing = _running_instance()
    if existing:
        home = f"{existing.rstrip('/')}/eagle" if not INTAKE_PREVIEW else existing.rstrip("/") + "/#intake-agent"
        print(f"题有据已经在运行：{home}（已为你打开）。")
        webbrowser.open_new_tab(home)
        return 0
    instance_mutex = InstanceMutex()
    if not instance_mutex.acquired:
        print("题有据正在另一个窗口启动或运行；为保护数据库，本次不会重复启动。")
        return 0
    job = None
    processes: list[subprocess.Popen] = []
    logs: list[object] = []
    service_url: str | None = None
    shutdown_token = secrets.token_urlsafe(24)
    try:
        _prepare()
        print("\n读题服务的密钥可在题有据的“设置 → 服务与密钥”中填写。")
        credential_pools = _saved_credential_pools()
        preferences = _model_preferences()
        model_env = model_preference_environment(preferences)
        base_env = _child_environment({
            key: value for key, value in os.environ.items()
            if key.upper() not in SECRET_NAMES
            and key.upper() not in MODEL_ENVIRONMENT_KEYS
            and key.upper() not in CREDENTIAL_STATUS_NAMES
        })
        base_env.update(_parallel_environment(base_env, credential_pools, preferences))
        # 模型角色和型号不是秘密，网页可用于状态展示；真正的密钥只交给后台工作者。
        web_env = dict(base_env)
        web_env["QB_SHUTDOWN_TOKEN"] = shutdown_token
        web_env.update(_credential_status_environment(credential_pools))
        web_env.update(model_env)
        worker_env = _worker_credential_environment(base_env, credential_pools)
        # Worker 执行题库标签与答案任务时同样需要统一凭据的可用状态标记。
        worker_env.update(_credential_status_environment(credential_pools))
        worker_env.update(model_env)
        del model_env
        assistant = preferences["primary_engine"] == provider_catalog.ASSISTANT_ENGINE
        primary_provider = _effective_primary(preferences, credential_pools)
        if not assistant and primary_provider is None:
            print("还没有填看图读题的密钥：只能查看已有题卡，不能读新题。"
                  "魔搭有免费的；也可以在设置里选“AI 助手读题”。")
        elif not credential_pools["mineru"]:
            print("未配置 MinerU Token：不能上传新卷；已有试卷、从 M3 导入、单题重读照常可用。")
        if assistant:
            print(f"模型分工：{ENGINE_NAMES[provider_catalog.ASSISTANT_ENGINE]}。")
        elif primary_provider is not None:
            primary_engine = provider_catalog.VISION[primary_provider]["engine"]
            checker_choice = preferences["checker_engine"]
            if checker_choice == "auto":
                checker_provider = next((provider for provider in provider_catalog.CHECKER_ORDER
                                         if provider != primary_provider and credential_pools.get(provider)),
                                        primary_provider)
                checker_choice = provider_catalog.VISION[checker_provider]["engine"]
            arbiter_names = {"primary": "跟随主读", "checker": "跟随复核", **ENGINE_NAMES}
            print(
                f"模型分工：主读 {ENGINE_NAMES[primary_engine]}；"
                f"复核 {ENGINE_NAMES.get(checker_choice, checker_choice)}；"
                f"裁决 {arbiter_names.get(preferences['arbiter_engine'], preferences['arbiter_engine'])}。"
            )
        del preferences
        del credential_pools
        port = _available_port()
        url = f"http://127.0.0.1:{port}"
        service_url = url
        _configure_lan_environment(web_env, port)
        job = ChildJob()
        web_env.update(_start_companion_sidecar(base_env, job, processes, logs))
        web, log = _start(_runserver_command(port), web_env, "web.log")
        processes.append(web)
        logs.append(log)
        job.add(web)
        _health(url, web)
        _write_instance(port)
        # 网页已经能打开，再启动后台工作者：它只接新卷，晚这一会儿不挡窗口。
        worker, log = _start(["run_worker"], worker_env, "worker.log")
        processes.append(worker)
        logs.append(log)
        job.add(worker)
        del worker_env
        if worker.poll() is not None:
            print("注意：后台工作者没有启动成功（可能已有另一个题有据在运行），新卷暂时不会被处理。"
                  "详情见 backend/runtime/worker.log")
        home = f"{url.rstrip('/')}/eagle" if not INTAKE_PREVIEW else url.rstrip("/") + "/#intake-agent"
        print(f"\n题有据题库工作台已就绪：{home}")
        print(f"切题核对：{url.rstrip('/')}/")
        webbrowser.open_new_tab(home)
        print("关闭此窗口或按 Ctrl+C 即停止本次服务。")
        try:
            input("也可以按回车停止服务：")
        except EOFError:
            while web.poll() is None:
                time.sleep(1)
        return 0
    except KeyboardInterrupt:
        print("\n正在停止服务……")
        return 0
    except Exception as exc:
        print(f"\n启动失败：{exc}")
        return 1
    finally:
        _clear_instance()
        _request_graceful_checkpoint(service_url, shutdown_token)
        if job is not None:
            job.close()
        for process in processes:
            if process.poll() is None:
                process.terminate()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=3)
        _finalize_database_checkpoint(DATABASE)
        for log in logs:
            log.close()
        instance_mutex.close()


if __name__ == "__main__":
    raise SystemExit(main())
