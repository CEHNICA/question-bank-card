"""题有据：仅本机使用的设置。"""

import os
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
_IN_TEST = any(arg in {"test", "pytest"} for arg in sys.argv)
TESTING = _IN_TEST
SECRET_KEY = os.environ.get("QB_DJANGO_SECRET_KEY", "local-only-question-bank-card")
DEBUG = os.environ.get("QB_DEBUG", "0") == "1"
# 局域网访问：服务固定监听 0.0.0.0（见 start_question_bank.py），非回环请求统一由
# qb_server.lan.LanAccessMiddleware 把关：来源网段、Host（只认 IP 字面量 / localhost /
# *.ts.net）、配对凭据、接口白名单。Django 自己的 ALLOWED_HOSTS 不再二次限制，否则
# 手机用局域网 IP 访问时会被 400 拦在中间件之前。设 QB_LAN=0 可退回只认本机 Host。
LAN_ACCESS_ENABLED = os.environ.get("QB_LAN", "1").strip().lower() not in {"0", "false", "off"}
ALLOWED_HOSTS = ["*"] if LAN_ACCESS_ENABLED else ["127.0.0.1", "localhost", "testserver"]
INSTALLED_APPS = ["django.contrib.contenttypes", "core"]
# 1.26.36（性能）：这三行中间件是补上来的，缺了它们这个软件会一直卡。
# GZip：以前没开，/api/papers/<id> 那 2.7 MB 的试卷详情全是明文传输
#       （web.log 里记到的响应头一个 Content-Encoding 都没有）。
# ConditionalGet：配合静态资源的 ETag，浏览器手上已有的文件能变成一次 304，
#       而不是每次开窗口重下 1.2 MB（app.js 483 KB + katex 266 KB + library.js 430 KB…）。
# 顺序照 Django 文档：GZip 在 Common 前面，ConditionalGet 在 Common 后面。
# LanAccessMiddleware 必须排第一：非回环请求先在这儿分诊，没放行的连视图都到不了。
MIDDLEWARE = [
    "qb_server.lan.LanAccessMiddleware",
    "qb_server.cors.LocalCorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.gzip.GZipMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.http.ConditionalGetMiddleware",
]
ROOT_URLCONF = "qb_server.urls"
TEMPLATES = []
WSGI_APPLICATION = "qb_server.wsgi.application"
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": Path(os.environ.get("QB_DATABASE", BASE_DIR / "db.sqlite3")),
        # Keep SQLite connections alive across requests so the 64 MB page cache
        # and 256 MB mmap configured in CoreConfig._tune_sqlite survive between
        # requests instead of being torn down on every HTTP hit. Disabled during
        # unit tests so temporary SQLite files can be unlinked cleanly on Windows.
        "CONN_MAX_AGE": 0 if _IN_TEST else 600,
        "CONN_HEALTH_CHECKS": not _IN_TEST,
        # Keep the normal application-wide transaction mode.  MinerU heartbeats
        # have a shorter, local busy timeout because dropping a progress tick is
        # preferable to blocking the worker's wait/cancel loop for 30 seconds.
        "OPTIONS": {"timeout": 30},
    }
}
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
TIME_ZONE = "Asia/Shanghai"
USE_TZ = True
DATA_ROOT = Path(os.environ.get("QB_DATA_ROOT", BASE_DIR / "data")).resolve()
# 测试一律用临时数据目录：默认的 backend/data 是老师真正的卷子文件夹，
# 测试往那儿写会攒下大量没人认领的目录（实测一轮全量测试攒了 300 MB）。
TEST_RUNNER = "qb_server.test_runner.IsolatedDataRootRunner"
FRONTEND_ROOT = Path(os.environ.get("QB_FRONTEND_ROOT", BASE_DIR.parent / "frontend")).resolve()
MAX_UPLOAD_BYTES = 50 * 1024 * 1024
# 长 PDF 会在本机流式保存后按页切片；源文件大小仍遵守 MinerU 当前的 200 MB 上限。
MAX_PDF_UPLOAD_BYTES = 200_000_000
DATA_UPLOAD_MAX_MEMORY_SIZE = 2 * 1024 * 1024
FILE_UPLOAD_MAX_MEMORY_SIZE = 5 * 1024 * 1024
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "loggers": {
        "core": {"handlers": ["console"], "level": "INFO"},
        # 后台出了没接住的错时，Django 把堆栈交给这个 logger。
        # 以前只配了 "core"，这个 logger 没人接 —— 堆栈哪儿也不去，事后连
        # 「为什么失败」都查不到（8.6 MB 的 web.log 里一条堆栈都没有）。
        "django.request": {"handlers": ["console"], "level": "ERROR", "propagate": False},
    },
}
