"""视觉切题预判与 MinerU 并行预跑（从 core.pipeline 拆出）。

包含 `_LayoutPlanAhead`、`_MineruAhead` 及单图 MinerU 补图资格判定；
由 core.pipeline 原名重导出，所有外部协作者通过 core.pipeline 属性访问以保持单测 monkeypatch 兼容。
"""

from __future__ import annotations

import logging
import shutil
import threading
import uuid
from copy import deepcopy

from django.conf import settings
from django.db import transaction

from . import db_retry, demo, mineru, segment, source_images
from .mineru import MineruError
from .models import Paper

logger = logging.getLogger("core.pipeline")

LAYOUT_PLAN_GRACE_SECONDS = 12.0
LAYOUT_PLAN_MAX_PAGES = 4
SPLIT_REGION_GRACE_SECONDS = 2.0

_ACTIVE_MINERU_AHEAD: dict[tuple[str, int], _MineruAhead] = {}
_ACTIVE_MINERU_AHEAD_LOCK = threading.Lock()
_AUTO_FALLBACK_REASON_PREFIXES = ("所选识读服务未完成", "自动解析未完成")


def _pipeline():
    from . import pipeline

    return pipeline


def register_mineru_ahead(paper_id, revision: int, ahead: _MineruAhead) -> None:
    with _ACTIVE_MINERU_AHEAD_LOCK:
        _ACTIVE_MINERU_AHEAD[(str(paper_id), int(revision))] = ahead


def pop_mineru_ahead(paper_id, revision: int) -> _MineruAhead | None:
    with _ACTIVE_MINERU_AHEAD_LOCK:
        return _ACTIVE_MINERU_AHEAD.pop((str(paper_id), int(revision)), None)


def cancel_mineru_ahead(paper_id) -> None:
    prefix = str(paper_id)
    with _ACTIVE_MINERU_AHEAD_LOCK:
        keys = [key for key in _ACTIVE_MINERU_AHEAD if key[0] == prefix]
        aheads = [_ACTIVE_MINERU_AHEAD.pop(key) for key in keys]
    for ahead in aheads:
        ahead.cancel()


class _LayoutPlanAhead:
    """Whole-page cut-plan scout running beside MinerU and vision reading."""

    def __init__(self, paper: Paper, revision: int) -> None:
        pipe = _pipeline()
        self.paper_id = paper.pk
        self.paper = paper
        self.revision = revision
        self.plan: dict | None = None
        self.pages: list[dict] = []
        self.engine_label = ""
        self.error: Exception | None = None
        self.stop = pipe.threading.Event()
        self.thread = pipe.threading.Thread(target=self._run, name=f"layout-plan-{paper.pk}", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def cancel(self) -> None:
        self.stop.set()

    def _run(self) -> None:
        pipe = _pipeline()
        try:
            engine = pipe.readers.strong_engine() or pipe.readers.primary_engine()
            if engine is None:
                self.error = pipe.readers.ReaderError("没有配置看图服务")
                return
            self.engine_label = f"{engine.provider}/{engine.model}"
            store = pipe.PageStore(self.paper)
            pages: list[dict] = []
            for page in (store.paper.pages or [])[:LAYOUT_PLAN_MAX_PAGES]:
                if self.stop.is_set():
                    return
                page_idx = int(page.get("page_idx", 0))
                image = store.load(page_idx)
                url = pipe.imaging.jpeg_data_url(image, long_side=2200)
                try:
                    items = pipe.readers.plan_cut_layout(engine, url)
                except pipe.readers.ReaderQuotaExhausted:
                    raise
                except pipe.readers.ReaderError:
                    items = []
                pages.append({"page_idx": page_idx, "items": items})
                self.pages = list(pages)
            self.plan = {"schema": 1, "engine": self.engine_label, "pages": pages}
            try:
                _source, _kind, digest = source_images.source_identity(self.paper)
                self.plan["source_sha256"] = digest
            except (OSError, ValueError, RuntimeError):
                pass
        except pipe.readers.ReaderQuotaExhausted as error:
            self.error = error
        except Exception as error:  # noqa: BLE001 - planner is advisory only
            logger.exception("layout planner failed for paper %s", self.paper_id)
            self.error = error
        finally:
            pipe.close_old_connections()

    def wait(self, timeout: float | None = None, *, cancel_on_timeout: bool = True) -> dict | None:
        if timeout is None:
            self.thread.join()
            return self.plan
        self.thread.join(timeout)
        if self.thread.is_alive():
            if cancel_on_timeout:
                self.stop.set()
            return None
        return self.plan


def _layout_plan_applicable(paper: Paper) -> bool:
    if getattr(settings, "TESTING", False):
        return False
    pages = paper.pages or []
    plan = paper.processing_plan or {}
    if plan.get("mode") in {"manual", "native"}:
        return False
    if not (
        not demo.is_demo(paper)
        and paper.kind == "image"
        and 1 <= len(pages) <= LAYOUT_PLAN_MAX_PAGES
        and not paper.archived
    ):
        return False
    try:
        return any(max(float(page.get("width") or 0), float(page.get("height") or 0)) >= 1000 for page in pages)
    except (TypeError, ValueError):
        return False


def _start_layout_plan_ahead(paper: Paper, revision: int) -> _LayoutPlanAhead | None:
    if not _layout_plan_applicable(paper):
        return None
    existing = (paper.processing_plan or {}).get("layout_plan")
    if isinstance(existing, dict):
        try:
            _source, _kind, digest = source_images.source_identity(paper)
        except (OSError, ValueError, RuntimeError):
            digest = ""
        if existing.get("source_sha256") == digest:
            return None
    try:
        ahead = _pipeline()._LayoutPlanAhead(paper, revision)
        ahead.start()
        return ahead
    except Exception:  # noqa: BLE001 - planner is advisory only
        logger.exception("paper %s could not start layout planner", paper.pk)
        return None


def _write_layout_plan(paper: Paper, revision: int, payload: dict) -> bool:
    def _write() -> bool:
        with transaction.atomic():
            current = Paper.objects.select_for_update().filter(pk=paper.pk).first()
            if current is None or int((current.processing_plan or {}).get("revision", 0)) != revision:
                return False
            plan = deepcopy(current.processing_plan or {})
            plan["layout_plan"] = payload
            current.processing_plan = plan
            current.save(update_fields=["processing_plan", "updated_at"])
            paper.processing_plan = plan
            return True

    return db_retry.run_sqlite_write(_write, atomic=False, label="write_layout_plan")


def _wait_layout_plan(
    paper: Paper, ahead: _LayoutPlanAhead | None, revision: int, *, timeout: float = LAYOUT_PLAN_GRACE_SECONDS
) -> dict | None:
    plan = ahead.wait(timeout, cancel_on_timeout=False) if ahead is not None else None
    if plan is None and ahead is not None and ahead.pages:
        plan = {"schema": 1, "engine": ahead.engine_label, "pages": list(ahead.pages), "partial": True}
    if plan:
        _write_layout_plan(paper, revision, plan)
    return plan or (paper.processing_plan or {}).get("layout_plan")


def _layout_plan_items(paper: Paper) -> dict[int, list[dict]]:
    payload = (paper.processing_plan or {}).get("layout_plan") or {}
    result: dict[int, list[dict]] = {}
    for page in payload.get("pages") or []:
        if not isinstance(page, dict) or type(page.get("page_idx")) is not int:
            continue
        items = page.get("items")
        if isinstance(items, list):
            result[int(page["page_idx"])] = [item for item in items if isinstance(item, dict)]
    return result


def _leading_printed_number(text: object) -> int | None:
    stripped = str(text or "").strip()
    year = segment.LEADING_YEAR_NUMBER_RE.match(stripped)
    if year is not None:
        return int(year.group(1))
    match = segment.NUMBER_RE.match(stripped)
    return int(match.group(1)) if match is not None else None


def _layout_plan_block_y(
    layout: segment.Layout, blocks: list[dict], page_idx: int, col: int, y: float, number: int
) -> tuple[float, float | None]:
    pipe = _pipeline()
    splits = layout.splits.get(page_idx, [])
    for block in blocks:
        bbox = block.get("bbox")
        if not bbox or int(block.get("page_idx", -1)) != page_idx or block.get("type") not in {"text", "title"}:
            continue
        if segment.column_of(splits, (bbox[0] + bbox[2]) / 2) != col:
            continue
        top, bottom = float(bbox[1]), float(bbox[3])
        if bottom - top < 20 or not (top + 12 < y < bottom - 6):
            continue
        if _leading_printed_number(block.get("text")) == number:
            continue
        if any(
            _leading_printed_number(part) == number
            for part in pipe._split_block_question_segments(block.get("text") or "")
        ):
            continue
        boundary = top + (bottom - top) * 0.56
        if boundary < y - 6:
            return boundary, 4.0
    return y, None


def _layout_plan_starts(
    paper: Paper,
    layout: segment.Layout,
    starts: list[segment.Start],
    blocks: list[dict],
    *,
    page_ids: set[int],
    page_loader,
) -> list[segment.Start]:
    pipe = _pipeline()
    scheduled = _layout_plan_items(paper)
    if not scheduled:
        return starts
    extra: list[segment.Start] = []
    for page_idx in sorted(set(page_ids) & set(scheduled)):
        items = sorted(scheduled[page_idx], key=lambda item: float(item.get("y") or 0))
        if not items:
            continue
        if len(items) > max(60, len(starts) * 3):
            logger.warning("layout plan for paper %s page %s has %s items; ignored", paper.pk, page_idx, len(items))
            continue
        splits = list(layout.splits.get(page_idx, []))
        if not splits and any(int(item.get("col", 1)) == 2 for item in items):
            if not blocks or segment._valid_split(page_idx, 500.0, blocks):
                splits = [500.0]
                layout.splits[page_idx] = splits
                if blocks:
                    layout.slots = segment._slots(paper.pages, blocks, layout.splits)
        edges = [0.0, *splits, 1000.0]
        for item in items:
            try:
                number = int(item.get("number") or 0)
                planner_col = int(item.get("col") or 0)
                y = float(item.get("y") or 0)
            except (TypeError, ValueError):
                continue
            if number <= 0 or planner_col not in (1, 2):
                continue
            col = 1 if planner_col == 2 and len(splits) >= 1 else 0
            if col >= len(edges) - 1:
                col = 0
            x = edges[col] + 5
            y = min(1000.0, max(0.0, y - 18.0))
            try:
                if blocks:
                    y = pipe._snap_located_start(blocks, layout, page_idx, col, y)
                else:
                    image = page_loader(page_idx)
                    row = int(y / 1000 * image.height)
                    row = pipe._snap_to_gap(image, row, max(12.0, image.height / 90.0))
                    y = row / max(1, image.height) * 1000
            except (OSError, ValueError, RuntimeError):
                continue
            pad = None
            if blocks:
                y, pad = _layout_plan_block_y(layout, blocks, page_idx, col, y, number)
            same_column = [start for start in [*starts, *extra] if start.page == page_idx and start.col == col]
            if any(abs(start.y - y) < 28 for start in same_column):
                continue
            if any(start.number == number and abs(start.y - y) < 140 for start in same_column):
                continue
            extra.append(
                segment.Start(
                    number=number,
                    page=page_idx,
                    x=x,
                    y=y,
                    seq=None,
                    at_start=True,
                    score=0.8,
                    source="layout_plan",
                    col=col,
                    pad=pad,
                )
            )
    return sorted([*starts, *extra], key=segment.Start.key)


def _merge_layout_plan_starts(
    paper: Paper,
    layout: segment.Layout,
    starts: list[segment.Start],
    blocks: list[dict],
    *,
    page_ids: set[int],
    page_loader,
) -> list[segment.Start]:
    return _layout_plan_starts(paper, layout, starts, blocks, page_ids=page_ids, page_loader=page_loader)


def _layout_plan_total(paper: Paper) -> int:
    return sum(len(items) for items in _layout_plan_items(paper).values())


class _MineruAhead:
    """小尺寸截图：MinerU 版面解析与看图识读同时发出。"""

    def __init__(self, paper: Paper, revision: int) -> None:
        pipe = _pipeline()
        self.paper_id = paper.pk
        self.revision = revision
        self.render, _kind = pipe.render_source(paper)
        self.page_count = max(1, len(paper.pages or []))
        self.folder = pipe.paper_dir(paper)
        self.stop = pipe.threading.Event()
        self.blocks: list[dict] | None = None
        self.error: Exception | None = None
        self.thread = pipe.threading.Thread(target=self._run, name=f"mineru-ahead-{paper.pk}", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def cancel(self) -> None:
        self.stop.set()

    def _run(self) -> None:
        pipe = _pipeline()
        archive = self.folder / "mineru_result.zip"
        state_file = self.folder / mineru.MINERU_STATE_FILE
        checkpoint = self.folder / mineru.MINERU_BATCH_FILE
        run_folder = self.folder / f".ahead-{self.revision}-{uuid.uuid4().hex}"
        wrote_state = False

        def cancelled() -> bool:
            return self.stop.is_set() or not pipe._run_current(self.paper_id, self.revision)

        def on_state(info: dict) -> None:
            nonlocal wrote_state
            if not self.stop.is_set() and pipe._run_current(self.paper_id, self.revision):
                wrote_state = True
                mineru.record_state(state_file, info)

        try:
            if archive.is_file():
                try:
                    self.blocks = pipe.load_blocks(archive, self.page_count)
                    if pipe._run_current(self.paper_id, self.revision):
                        checkpoint.unlink(missing_ok=True)
                    return
                except MineruError:
                    if cancelled():
                        return
                    archive.unlink(missing_ok=True)
            run_folder.mkdir(parents=True, exist_ok=True)
            download = run_folder / "mineru_result.zip"
            pipe.request_extract_file_from_pool(
                self.render,
                download,
                self.page_count,
                on_state=on_state,
                cancel=cancelled,
                checkpoint=checkpoint,
                heartbeat=lambda: pipe._paper_heartbeat(self.paper_id, revision=self.revision),
            )
            blocks = pipe.load_blocks(download, self.page_count)
            with transaction.atomic():
                paper = Paper.objects.select_for_update().filter(pk=self.paper_id).first()
                if (
                    paper is None
                    or self.stop.is_set()
                    or (paper.processing_plan or {}).get("revision", 0) != self.revision
                ):
                    return
                if not archive.exists():
                    download.replace(archive)
                checkpoint.unlink(missing_ok=True)
                self.blocks = blocks
        except Exception as error:  # noqa: BLE001 - 同步抠图失败只退回「请核对」，不影响识读
            self.error = error
        finally:
            if wrote_state and pipe._run_current(self.paper_id, self.revision):
                state_file.unlink(missing_ok=True)
            shutil.rmtree(run_folder, ignore_errors=True)
            pipe.close_old_connections()

    def wait(self, timeout: float | None = None, *, cancel_on_timeout: bool = True) -> list[dict] | None:
        if timeout is None:
            self.thread.join()
            return self.blocks
        self.thread.join(timeout)
        if self.thread.is_alive():
            if cancel_on_timeout:
                self.stop.set()
            return None
        return self.blocks


def _mineru_user_stopped(paper: Paper) -> bool:
    pipe = _pipeline()
    plan = paper.processing_plan or {}
    if plan.get("mineru_stopped"):
        return True
    try:
        return (pipe.paper_dir(paper) / mineru.CANCEL_FILE).is_file()
    except OSError:
        return False


def is_auto_fallback_single_image(paper: Paper | None) -> bool:
    """Single-image vision_direct task that fell back to manual after a transient/quota failure."""
    if paper is None or paper.kind != "image" or len(paper.pages or []) != 1:
        return False
    plan = paper.processing_plan or {}
    if plan.get("mode") != "manual" or not plan.get("cloud_authorized"):
        return False
    if _mineru_user_stopped(paper):
        return False
    if plan.get("fallback_auto_manual"):
        return bool(plan.get("figure_followup")) or plan.get("requested_mode") == "auto"
    reason = str(plan.get("fallback_reason") or "")
    return (
        plan.get("requested_mode") == "auto"
        and bool(plan.get("figure_followup"))
        and reason.startswith(_AUTO_FALLBACK_REASON_PREFIXES)
    )


def single_image_mineru_followup_allowed(paper: Paper | None, *, require_figure_followup: bool = True) -> bool:
    """Whether a single-image paper is authorized to run async MinerU figure followup."""
    if paper is None or paper.archived or demo.is_demo(paper):
        return False
    if paper.kind != "image" or len(paper.pages or []) != 1:
        return False
    plan = paper.processing_plan or {}
    if not plan.get("cloud_authorized") or _mineru_user_stopped(paper):
        return False
    if require_figure_followup and not plan.get("figure_followup"):
        return False
    return plan.get("mode") == "vision_direct" or is_auto_fallback_single_image(paper)


def single_image_mineru_ready(paper: Paper) -> bool:
    """Whether cached MinerU blocks exist locally or MinerU credentials are configured."""
    pipe = _pipeline()
    try:
        if (pipe.paper_dir(paper) / "mineru_result.zip").is_file():
            return True
    except OSError:
        pass
    return bool(pipe.readers.configured("mineru"))


def _start_mineru_ahead(paper: Paper, run_revision: int) -> _MineruAhead | None:
    pipe = _pipeline()
    plan = paper.processing_plan or {}
    if plan.get("mode") != "vision_direct" or not plan.get("figure_followup"):
        return None
    try:
        ahead = pipe._MineruAhead(paper, run_revision)
        ahead.start()
        return ahead
    except Exception:  # noqa: BLE001
        logger.exception("paper %s could not start parallel MinerU", paper.pk)
        return None
