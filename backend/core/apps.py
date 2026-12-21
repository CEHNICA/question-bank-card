import logging
import os
import shutil
import sys
import tempfile
import threading
import time
from pathlib import Path

from django.apps import AppConfig
from django.conf import settings

from core import verdict_cache

logger = logging.getLogger(__name__)

UPLOAD_STAGING_PREFIX = ".uploading-"
UPLOAD_STAGING_MIN_AGE_SECONDS = 600
# 删除任务时先把卷子目录改名成这个，再删数据库记录、最后删文件。
DELETE_STAGING_PREFIX = ".deleting-"
DELETE_STAGING_MIN_AGE_SECONDS = 600
# 复制题目图片、排版截图、导出 PDF 留下的系统临时目录前缀与过期时间。
# ``tiyouju-pdf-*`` 是导出 PDF（以及 Word 里的公式图片）时用的浏览器 profile，
# 一次就是 6 MB 上下。它以前不在这个名单里：导出中途被掐断（程序被关、
# 清理撞上 Windows 文件占用）留下的目录，永远没人回收 —— 实测能攒下十几个，
# 几十 MB 就这么占着老师的临时盘。所以这里把它一并纳入启动清扫。
SYSTEM_TEMP_PREFIXES = ("tiyouju-clip-", "tiyouju-shot-", "tiyouju-pdf-")
SYSTEM_TEMP_MIN_AGE_SECONDS = 3600


def discard_interrupted_uploads() -> list[str]:
    """删掉上一次没能收尾的上传暂存目录。

    ``views.papers`` 先把文件写进 ``DATA_ROOT/.uploading-<uuid>/`` 再校验；校验不过
    就在同一个请求里删掉它。可 ``rmtree`` 在 Windows 上会因为文件被占用而失败，
    进程被强杀时更是根本走不到那一步——目录就留在磁盘上，里面是老师那份卷子的
    完整副本（PDF 上限 200 MB）。上传视图里那句「下次启动会按 .uploading-* 规则继续
    清理」说的就是这里：这个函数以前并不存在，所以那句话一直是假的。

    只处理 ``DATA_ROOT`` 下一层、名字以 ``.uploading-`` 开头的目录，并且放过还在
    写的——200 MB 的卷在慢盘上能写十几分钟，而目录是上传**开始时**建的，看目录自身
    的时间会把它当成陈旧目录，连正在写的文件一起删掉。所以年龄取「里面最新的那个
    文件」的时间：正在写就一直新鲜。另外放过刚建好不到 10 分钟的，万一同一时刻
    有另一个进程在传。启动路径上抛异常就是软件起不来，所以全部吞掉。
    """
    removed: list[str] = []
    root = Path(settings.DATA_ROOT)
    if not root.is_dir():
        return removed
    now = time.time()
    for entry in root.iterdir():
        if not entry.name.startswith(UPLOAD_STAGING_PREFIX) or not entry.is_dir():
            continue
        try:
            if now - _newest_mtime(entry) < UPLOAD_STAGING_MIN_AGE_SECONDS:
                continue
            shutil.rmtree(entry)
        except OSError as exc:
            logger.warning("清理残留的上传暂存目录 %s 失败：%s", entry, exc)
            continue
        removed.append(entry.name)
    if removed:
        logger.info("已清理 %d 个中断的上传暂存目录：%s", len(removed), "、".join(removed))
    return removed


def discard_interrupted_deletes() -> list[str]:
    """删掉上一次没删干净的「正在删除」目录。

    删一项任务时先把它的卷子目录改名成 ``.deleting-<uuid>-<hex>``，再删数据库记录、
    最后删文件。第三步在 Windows 上会因为文件正被打开而失败，界面于是告诉老师
    「关闭程序并重新启动后会继续清理」——**那句话以前是假的**：启动清理只认
    ``.uploading-``，``.deleting-`` 没有人管，那份原卷（PDF 上限 200 MB）就永远留在
    磁盘上。现在这句话有兑现的地方了。

    年龄判断比上传那条更要紧：目录是改**名**得来的，改名不刷新时间戳（实测 mtime 和
    ctime 都还是上传那天的），一份三天前传的老卷子被改名后看起来就像陈旧目录。所以
    ``views.paper`` 改完名会顺手 ``os.utime`` 一下，这里才有「刚改名」和「上次没删
    干净」的分界。也因此同一个 10 分钟的门槛不能省：刚改完名、事务还没提交的目录要是
    被这里扫掉，回滚时 ``staged.replace(folder)`` 就会失败，留下一条文件已经没了的
    数据库记录。
    """
    removed: list[str] = []
    root = Path(settings.DATA_ROOT)
    if not root.is_dir():
        return removed
    now = time.time()
    for entry in root.iterdir():
        if not entry.name.startswith(DELETE_STAGING_PREFIX) or not entry.is_dir():
            continue
        try:
            if now - _newest_mtime(entry) < DELETE_STAGING_MIN_AGE_SECONDS:
                continue
            shutil.rmtree(entry)
        except OSError as exc:
            logger.warning("清理残留的待删除目录 %s 失败：%s", entry, exc)
            continue
        removed.append(entry.name)
    if removed:
        logger.info("已清理 %d 个上次没删干净的任务目录：%s", len(removed), "、".join(removed))
    return removed


def discard_stale_system_temps() -> list[str]:
    """清理遗留的系统临时目录（剪贴板出图、排版截图、PDF 排版 profile）。

    老师每次点「复制题目图片」「导出 PDF 截图」或导出 PDF，系统会在系统临时
    目录下创建 ``tiyouju-clip-*``、``tiyouju-shot-*`` 与 ``tiyouju-pdf-*`` 目录。
    Office 等外部程序需要通过 ``file:///`` 路径读取剪贴板图片，因此新目录需保留一段时间；
    超过 1 小时未变动的历史临时目录在启动时安全清理，防止长时间运行填满系统临时盘。

    年龄看的是目录里最新的那个文件，而不是目录自身 —— 正在导出的 PDF profile
    一直在写文件，看目录自身的时间会把它当成陈旧目录，连正在用的也一起删掉。
    """
    removed: list[str] = []
    temp_dir = Path(tempfile.gettempdir())
    if not temp_dir.is_dir():
        return removed
    now = time.time()
    for entry in temp_dir.iterdir():
        if not any(entry.name.startswith(p) for p in SYSTEM_TEMP_PREFIXES) or not entry.is_dir():
            continue
        try:
            if now - _newest_mtime(entry) < SYSTEM_TEMP_MIN_AGE_SECONDS:
                continue
            shutil.rmtree(entry)
        except OSError as exc:
            logger.warning("清理残留的系统临时目录 %s 失败：%s", entry, exc)
            continue
        removed.append(entry.name)
    if removed:
        logger.info("已清理 %d 个残留的系统临时目录：%s", len(removed), "、".join(removed))
    return removed


def _newest_mtime(folder: Path) -> float:
    """目录里最新的一个时间戳；空目录就是它自己的时间。"""
    newest = folder.stat().st_mtime
    for path in folder.rglob("*"):
        try:
            newest = max(newest, path.stat().st_mtime)
        except OSError:
            continue
    return newest


_WAL_INITIALIZED_LOCK = threading.Lock()
_WAL_INITIALIZED_PATHS: set[str] = set()


def _tune_sqlite(sender, connection, **kwargs):
    """配置 SQLite 的 WAL 并发、持久性、锁等待、主动 Checkpoint 阈值与缓存。

    设计说明（P0 数据库一致性加固）：
    - ``journal_mode=WAL`` + ``synchronous=FULL``：保持读写并发的同时确保已提交事务
      经 fsync 落盘，防止异常断电或进程强杀回退写入；
    - ``busy_timeout=30000``：避免 ``run_worker`` 与 ``runserver`` 并发写入时触发
      ``sqlite3.OperationalError: database is locked``；
    - ``wal_autocheckpoint=100``（约 400 KB）：相比 SQLite 默认 1000 页（约 4 MB），
      将新写入滞留在 ``-wal`` 的窗口缩小 10 倍，大幅降低主库文件与运行态脱节的风险；
    - ``mmap_size=67108864``（64 MB）+ ``cache_size=-65536``（64 MB）：在维持题库高速
      翻页的同时，避免过大内存映射在 Windows 下放大文件句柄滞留问题；
    - 记录底层文件身份 ``(st_dev, st_ino)``，供关键写路径检测磁盘文件被外部替换。
    """
    if connection.vendor != "sqlite":
        return
    from core import sqlite_safety

    db_name = str(connection.settings_dict.get("NAME") or "")
    need_wal = db_name != ":memory:"
    if need_wal:
        sqlite_safety.record_database_identity(db_name)
        with _WAL_INITIALIZED_LOCK:
            need_wal = db_name not in _WAL_INITIALIZED_PATHS
    with connection.cursor() as cursor:
        try:
            cursor.execute("PRAGMA busy_timeout=30000")
            if need_wal:
                cursor.execute("PRAGMA journal_mode=WAL")
                with _WAL_INITIALIZED_LOCK:
                    _WAL_INITIALIZED_PATHS.add(db_name)
            cursor.execute("PRAGMA synchronous=FULL")
            cursor.execute("PRAGMA wal_autocheckpoint=100")
        except Exception as exc:  # noqa: BLE001
            logger.warning("SQLite WAL/同步参数配置未完全生效：%s", exc)
        cursor.execute("PRAGMA mmap_size=67108864")  # 64 MB
        cursor.execute("PRAGMA cache_size=-65536")  # 64 MB
        cursor.execute("PRAGMA temp_store=MEMORY")


def _run_startup_sweeps() -> None:
    from core.library_transfer import purge_legacy_auto_backups

    for sweep in (
        discard_interrupted_uploads,
        discard_interrupted_deletes,
        discard_stale_system_temps,
        purge_legacy_auto_backups,
    ):
        try:
            sweep()
        except Exception as exc:  # 清理失败绝不能挡住软件启动。
            logger.warning("启动时清理残留目录未完成：%s", exc)


def _start_background_work() -> None:
    try:
        from django.db.backends.signals import connection_created

        connection_created.connect(_tune_sqlite, dispatch_uid="qb_tune_sqlite")
    except Exception as exc:
        logger.warning("SQLite 调优没挂上：%s", exc)
    # 1.26.50：这里原来会后台先把 /api/papers 跑一遍。现在不跑了 ——
    # 老师打开软件时页面本来就要拉这个接口，两边各算一遍反而更慢；
    # 而且判定结果现在会落盘复用（core/verdict_cache.py），第二次打开本来就快。


_LAN_AUTOSTART_DONE = False


def _start_lan_listener_async() -> None:
    """若上次退出前已开启局域网访问，则在后台异步恢复动态局域网监听（不拖慢冷启动）。"""
    global _LAN_AUTOSTART_DONE
    if _LAN_AUTOSTART_DONE:
        return
    if any(arg in {"test", "pytest"} for arg in sys.argv):
        return
    if os.environ.get("QB_LAN_DYNAMIC", "").strip().lower() not in {"1", "true", "yes", "on"}:
        return
    try:
        port = int(str(os.environ.get("QB_SERVER_PORT") or "").strip() or "0")
    except ValueError:
        return
    if not (0 < port < 65536):
        return
    _LAN_AUTOSTART_DONE = True

    def _boot() -> None:
        try:
            from core import lan_server

            lan_server.sync_if_enabled(port)
        except Exception as exc:  # noqa: BLE001
            logger.warning("异步恢复局域网监听失败：%s", exc)

    timer = threading.Timer(0.2, _boot)
    timer.daemon = True
    timer.start()


class CoreConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "core"

    def ready(self):
        from core import library_fts

        # 1.26.50：判定结果存到磁盘复用 —— 第二次打开软件不用再解析几千道题
        # 的 JSON 字段（冷启动那一遍要 3.9 秒）。接不上也不影响软件能用。
        verdict_cache.install()
        library_fts.install_signals()
        _start_background_work()
        # 磁盘清扫放到后台守护线程，避免冷启动时递归扫 %TEMP% 与 DATA_ROOT 拖慢首屏响应。
        if any(arg in {"test", "pytest"} for arg in sys.argv):
            _run_startup_sweeps()
        else:
            threading.Thread(target=_run_startup_sweeps, name="qb-startup-sweep", daemon=True).start()
            _start_lan_listener_async()
            from core import model_catalog

            # 先用本地缓存恢复 last-known-good，再后台向官网要最新目录；不阻塞首屏。
            try:
                model_catalog.bootstrap()
            except Exception:
                pass
            model_catalog.ensure_fresh_async()
