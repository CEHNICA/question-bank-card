"""Accept and prepare original documents without calling recognition services."""

from __future__ import annotations

import logging
from collections import OrderedDict
from copy import deepcopy
from dataclasses import asdict, is_dataclass
from pathlib import Path

from django.conf import settings
from django.db import OperationalError, transaction
from django.utils import timezone
from PIL import Image

from . import (
    cuts,
    db_retry,
    features,
    figure_policy,
    imaging,
    native_pdf,
    qtypes,
    segment,
    source_images,
    tables,
    task_router,
    word,
)
from .models import Block, Paper, Question, QuestionGroup, RegionRead

logger = logging.getLogger(__name__)

MODES = {"auto", "manual", "native", "mineru"}
BOOK_MANUAL_REASON = (
    "教材或讲义中的题号可能按章节重新开始，本机暂不自动切题；已保留完整原页供手工框题，避免把不同章节的题合并。"
)
MULTI_PAPER_MANUAL_REASON = (
    "这份文件的题号多次从头开始，可能包含多套试卷。已保留完整原页供手工框题，避免把不同试卷的题合并。"
)


def _native_segmentation_review(result: dict, blocks: list[dict]) -> tuple[list[dict], dict[int, list[str]], list[str]]:
    """Keep local boundary evidence visible without locating gaps remotely."""
    from .pipeline import merged_question_flag

    diagnostics, messages = [], []
    flags: dict[int, list[str]] = {}
    blocks_by_seq = {block.get("seq"): block for block in blocks}
    for item in result.get("questions", []):
        number = item["number"]
        notes = list(dict.fromkeys(str(note) for note in item.get("segmentation_notes") or [] if note))
        flags[number] = list(
            dict.fromkeys([*(str(flag) for flag in item.get("segmentation_flags") or [] if flag), *notes])
        )
        messages.extend(notes)
        if notes or flags[number] or item.get("segmentation"):
            diagnostics.append(
                {
                    "code": "question_segmentation_review",
                    "question_number": number,
                    "notes": notes,
                    "flags": list(flags[number]),
                    "metadata": deepcopy(item.get("segmentation") or {}),
                }
            )
        for diagnostic in item.get("segmentation_diagnostics") or []:
            if isinstance(diagnostic, dict):
                diagnostics.append({**deepcopy(diagnostic), "question_number": number})

    gaps: dict[int, dict] = {}
    for number, previous in result.get("missing") or []:
        record = gaps.setdefault(
            previous.number,
            {
                "code": "missing_question_numbers",
                "question_number": previous.number,
                "previous_number": previous.number,
                "numbers": [],
                "page_idx": previous.page,
                "source_anchor_seq": previous.seq,
            },
        )
        if number not in record["numbers"]:
            record["numbers"].append(number)
        warning = merged_question_flag(number)
        previous_flags = flags.setdefault(previous.number, [])
        if warning not in previous_flags:
            previous_flags.append(warning)
    for record in gaps.values():
        block = blocks_by_seq.get(record["source_anchor_seq"])
        if block and block.get("bbox"):
            record["bbox"] = list(block["bbox"])
        record["numbers"].sort()
        numbers = "、".join(str(number) for number in record["numbers"])
        record["message"] = (
            f"没有找到第 {numbers} 题的题号，可能和第 {record['previous_number']} 题在同一张卡里；"
            "请对照原卷，必要时调整范围或手工补题。"
        )
        messages.append(record["message"])
        diagnostics.append(record)

    leading = result.get("leading")
    leading = asdict(leading) if is_dataclass(leading) and not isinstance(leading, type) else leading
    if isinstance(leading, dict) and leading.get("status") in {"repaired", "suspected"}:
        # The shared segmenter also serves MinerU imports. A native intake is
        # still an original-image draft, never a promise of a subsequent read.
        message = str(leading.get("message") or "").replace("MinerU 漏读了", "本地文字层未读到")
        message = message.replace("新增题卡仍按正常流程识读。", "")
        number = 1 if leading["status"] == "repaired" else leading.get("first_detected")
        diagnostic = {
            **deepcopy(leading),
            "code": "leading_question_check",
            "question_number": number,
            "message": message,
        }
        candidate = blocks_by_seq.get(leading.get("candidate_seq"))
        if candidate:
            diagnostic.update(page_idx=candidate["page_idx"], bbox=list(candidate["bbox"]))
        diagnostics.append(diagnostic)
        if message:
            messages.append(message)
            if number is not None and message not in flags.setdefault(number, []):
                flags[number].append(message)
    return diagnostics, flags, list(dict.fromkeys(messages))


def _mark_native_starts(items: list[dict]) -> None:
    """Give local text-layer starts their real source before the ink pass.

    ``segment._candidates`` leaves the default ``mineru`` label on every start,
    including the ones built from ``native_pdf``.  The source is not cosmetic:
    ``cuts.snap_cuts`` only moves known-safe starts, and the diagnostic must
    not call a local text line a cloud block.
    """

    for item in items:
        start = item.get("start")
        if isinstance(start, dict) and start.get("source") in {None, "mineru"}:
            start["source"] = "native"


def _ink_page_loader(paper: Paper):
    """Render pages for the ink pass at a size that is cheap to keep in memory.

    ``PageStore`` keeps full 3000 px pages for cropping.  The ink pass only
    reads row profiles, so 1800 px on the long side is enough; two pages are
    all the adjacent-question pass needs at a time.
    """

    source, kind, _digest = source_images.source_identity(paper)
    memory: OrderedDict[int, Image.Image] = OrderedDict()

    def load(page_idx: int) -> Image.Image:
        if page_idx in memory:
            memory.move_to_end(page_idx)
            return memory[page_idx]
        image = imaging.render_source_page(source, kind, page_idx, long_side=1800)
        memory[page_idx] = image
        while len(memory) > 2:
            memory.popitem(last=False)
        return image

    return load


def _snap_native_cuts(paper: Paper, items: list[dict], layout: segment.Layout | None, plan: dict) -> dict | None:
    """Correct native text-layer cuts that run through ink.

    This is deliberately a no-op unless the experimental switch is on.  A
    failure or an unreadable page leaves every original range untouched; the
    intake must still produce its text-layer draft.
    """

    if not items or not features.enabled("native_ink_snap"):
        return None
    _mark_native_starts(items)
    try:
        moved = cuts.snap_cuts(items, _ink_page_loader(paper), layout)
    except Exception as exc:  # noqa: BLE001 - a failed hint must not fail intake
        plan["native_ink_snapped_cuts"] = 0
        return {
            "code": "native_ink_snap_failed",
            "message": "按墨迹校正切线失败，已保留原范围。",
            "error": type(exc).__name__,
        }
    plan["native_ink_snapped_cuts"] = moved
    if not moved:
        return None
    return {
        "code": "native_ink_snap",
        "moved_cuts": moved,
        "message": f"按墨迹微调了 {moved} 处切线；只改范围，不改题面。",
    }


def _prepare_word_direct(paper: Paper) -> Paper:
    """Word (.docx / .doc) 双轨直读：直接提取题面/公式/表格/配图/答案，并准备原貌或 HTML 兜底核验证据。"""
    folder = Path(settings.DATA_ROOT) / str(paper.pk)
    prepared = word.prepare_word_sources(Path(paper.source_path), folder, pdf_target=folder / "converted.pdf")
    paper.render_path = str(prepared["pdf_path"])
    source, kind, digest = source_images.source_identity(paper)
    paper.pages = imaging.page_sizes(source, kind)
    if not paper.pages:
        raise ValueError("原文件没有有效页面")

    plan = deepcopy(paper.processing_plan or {})
    revision = int(plan.get("revision", 0)) + 1
    extracted = prepared["extracted"]
    evidence_source = prepared["evidence_source"]
    plan.update(
        {
            "schema": 1,
            "revision": revision,
            "mode": "native",
            "word_direct": True,
            "evidence_source": evidence_source,
            "evidence_app": prepared["evidence_app"],
            "render_sha256": digest,
        }
    )
    if plan.get("auto_material_type") and len(paper.pages) >= 40:
        paper.material_type = Paper.MaterialType.BOOK

    mapped_pdf = word.map_word_questions_to_pdf(
        extracted["questions"], source, paper.pages, has_answer_chapter=bool(extracted.get("has_answer_chapter"))
    )
    plan["pages"] = mapped_pdf["pages"] or [
        {"page_idx": p["page_idx"], "mode": "native", "warnings": []} for p in paper.pages
    ]
    warnings: list[str] = list(plan.get("warnings") or [])
    if evidence_source == "html_fallback":
        warnings.append(
            "本机未检测到 Microsoft Word 或 WPS，已生成本地排版还原预览供核对；题面、公式与配图均由原件直接提取。"
        )
    warnings.extend(extracted.get("warnings") or [])

    if paper.material_type == Paper.MaterialType.BOOK:
        plan.update(mode="manual", word_direct=False, native_book_fallback=True, fallback_reason=BOOK_MANUAL_REASON)
        plan["pages"] = [{**page, "mode": "manual"} for page in plan["pages"]]
        plan["warnings"] = list(dict.fromkeys(warnings))
        with transaction.atomic():
            locked = Paper.objects.select_for_update().get(pk=paper.pk)
            if locked.questions.exists() or locked.blocks.exists():
                raise ValueError("已有题卡或解析结果，请选择转手工；现有成果不会重新覆盖。")
            paper.processing_plan = plan
            paper.status, paper.error = Paper.Status.READY, ""
            paper.save(
                update_fields=[
                    "processing_plan",
                    "render_path",
                    "pages",
                    "material_type",
                    "status",
                    "error",
                    "updated_at",
                ]
            )
            QuestionGroup.objects.create(
                paper=paper,
                title=paper.display_name,
                kind=QuestionGroup.Kind.OTHER,
                sequence=0,
                page_start=1,
                page_end=len(paper.pages),
                metadata={"pages": list(range(len(paper.pages))), "source": "manual"},
            )
            if mapped_pdf["blocks"]:
                Block.objects.bulk_create([Block(paper=paper, **b) for b in mapped_pdf["blocks"]], batch_size=300)
        return paper

    fig_dir = folder / "word-figures"
    sol_fig_dir = folder / "word-solution-figures"
    parsed_questions = extracted["questions"]
    distinct_group_indices = sorted({int(q["group_idx"]) for q in parsed_questions}) or [0]

    with transaction.atomic():
        locked = Paper.objects.select_for_update().get(pk=paper.pk)
        if locked.questions.exists() or locked.blocks.exists():
            raise ValueError("已有题卡或解析结果，请选择转手工；现有成果不会重新覆盖。")
        plan["warnings"] = list(dict.fromkeys(warnings))
        paper.processing_plan = plan
        paper.notes = list(dict.fromkeys([*(paper.notes or []), *warnings]))
        paper.status, paper.error = Paper.Status.READY, ""
        paper.save(
            update_fields=[
                "processing_plan",
                "render_path",
                "pages",
                "material_type",
                "notes",
                "status",
                "error",
                "updated_at",
            ]
        )
        if mapped_pdf["blocks"]:
            Block.objects.bulk_create([Block(paper=paper, **b) for b in mapped_pdf["blocks"]], batch_size=300)

        groups_by_idx: dict[int, QuestionGroup] = {}
        for seq_no, g_idx in enumerate(distinct_group_indices):
            sec_titles = [q["section"] for q in parsed_questions if q["group_idx"] == g_idx and q.get("section")]
            g_title = (
                sec_titles[0][:255] if (len(distinct_group_indices) > 1 and sec_titles) else paper.display_name[:255]
            )
            groups_by_idx[g_idx] = QuestionGroup.objects.create(
                paper=paper,
                title=g_title,
                kind=QuestionGroup.Kind.EXAM,
                sequence=seq_no,
                page_start=1,
                page_end=len(paper.pages),
                metadata={"pages": list(range(len(paper.pages))), "source": "word"},
            )

        for idx, q_data in enumerate(parsed_questions):
            m_info = mapped_pdf["mapped"][idx]
            regions = m_info["regions"]
            candidates = m_info["candidates"]
            group = groups_by_idx[int(q_data["group_idx"])]

            saved_figs: list[dict] = []
            # 旧版公式原图是逐个占位保存的：一份卷子里单题 30+ 个公式很常见，
            # 上限给足，否则超出部分的【公式N】占位没有图可还原。
            for f_idx, raw_fig in enumerate(q_data["figures"][:120]):
                fig_bytes = raw_fig.get("bytes")
                sha = raw_fig.get("sha256")
                if not isinstance(fig_bytes, bytes) or not isinstance(sha, str):
                    continue
                fig_dir.mkdir(parents=True, exist_ok=True)
                fname = f"fig_{sha[:24]}.png"
                target_fig = fig_dir / fname
                if not target_fig.is_file():
                    target_fig.write_bytes(fig_bytes)
                if f_idx < len(candidates):
                    f_page = candidates[f_idx]["page_idx"]
                    f_bbox = list(candidates[f_idx]["bbox"])
                else:
                    r0 = regions[0]
                    f_page = r0["page_idx"]
                    ry0, ry1 = float(r0["bbox"][1]), float(r0["bbox"][3])
                    band = max(12.0, min(120.0, (ry1 - ry0) * 0.4))
                    f_bbox = [
                        round(float(r0["bbox"][0]) + 10.0, 1),
                        round(max(ry0, ry1 - band), 1),
                        round(min(960.0, float(r0["bbox"][2]) - 10.0), 1),
                        round(ry1, 1),
                    ]
                fig_entry = {
                    "slot": raw_fig.get("slot") or "stem",
                    "page_idx": f_page,
                    "bbox": f_bbox,
                    "source": "manual",
                    "word_asset": fname,
                }
                # 旧版公式（Equation 3.0/MathType）降级成原图时：记下它对应题干里的
                # 第几个【公式N】占位和 Word 标的显示尺寸，前端才能把占位换回行内公式。
                raw_seq = raw_fig.get("formula_seq")
                if isinstance(raw_seq, int) and not isinstance(raw_seq, bool) and raw_seq > 0:
                    fig_entry["formula_seq"] = raw_seq
                for pt_key in ("display_w_pt", "display_h_pt"):
                    raw_pt = raw_fig.get(pt_key)
                    if isinstance(raw_pt, (int, float)) and not isinstance(raw_pt, bool) and raw_pt > 0:
                        fig_entry[pt_key] = round(float(raw_pt), 2)
                # 原卷版式元数据（对齐 / 原宽 mm / 同行分组 / 环绕方向）随图入库，
                # 导出时按原卷版面还原，不再默认堆到题后或绕到文字右侧。
                for layout_key in ("align", "width_mm", "row_group", "layout"):
                    raw_val = raw_fig.get(layout_key)
                    if raw_val is not None and raw_val != "":
                        fig_entry[layout_key] = raw_val
                saved_figs.append(fig_entry)

            sol_fig_specs: list[dict] = []
            # 同上：解析里的旧版公式占位也可能 30+ 个，别截断到 24 个让后面的占位没图。
            for raw_sol in q_data["solution_images"][:120]:
                s_bytes = raw_sol.get("bytes")
                s_sha = raw_sol.get("sha256")
                if not isinstance(s_bytes, bytes) or not isinstance(s_sha, str):
                    continue
                sol_fig_dir.mkdir(parents=True, exist_ok=True)
                sfname = f"sol_{s_sha[:24]}.png"
                target_sol = sol_fig_dir / sfname
                if not target_sol.is_file():
                    target_sol.write_bytes(s_bytes)
                sol_spec = {
                    "file": sfname,
                    "sha256": s_sha,
                    "width": int(raw_sol["width"]),
                    "height": int(raw_sol["height"]),
                }
                raw_sol_seq = raw_sol.get("formula_seq")
                if isinstance(raw_sol_seq, int) and not isinstance(raw_sol_seq, bool) and raw_sol_seq > 0:
                    sol_spec["formula_seq"] = raw_sol_seq
                for pt_key in ("display_w_pt", "display_h_pt"):
                    raw_pt = raw_sol.get(pt_key)
                    if isinstance(raw_pt, (int, float)) and not isinstance(raw_pt, bool) and raw_pt > 0:
                        sol_spec[pt_key] = round(float(raw_pt), 2)
                sol_fig_specs.append(sol_spec)

            qtype = q_data["question_type"]
            stem = q_data["stem"]
            options = q_data["options"]
            flags = list(q_data["flags"])
            flags = qtypes.with_flag(flags, qtype)
            if qtypes.fill_blank_without_slot(qtype, stem) and qtypes.FLAG_FILL_NO_SLOT not in flags:
                flags.append(qtypes.FLAG_FILL_NO_SLOT)

            has_table = tables.has_table(stem)
            cand_assignments = {str(c["label"]): ("table" if has_table else "decoration") for c in candidates}
            read_record: dict = {
                "engine": "word_direct",
                "stem": stem,
                "options": options,
                "type": qtype,
                "figures": cand_assignments,
            }
            if q_data.get("label") and not q_data.get("is_plain_numeric", True):
                read_record["word_label"] = str(q_data["label"])
            if sol_fig_specs:
                read_record["solution_figures"] = sol_fig_specs

            question = Question(
                paper=paper,
                group=group,
                number=int(q_data["number"]),
                section=q_data["section"],
                question_type=qtype,
                regions=regions,
                regions_auto=regions,
                start_source="word",
                source_kind=q_data.get("source_kind") or Question.SourceKind.UNKNOWN,
                body_mode="text",
                processing_mode="auto",
                stem=stem,
                options=options,
                origin=q_data["origin"],
                answer=q_data["answer"],
                analysis=q_data["analysis"],
                figures=saved_figs,
                figure_candidates=candidates,
                read_a=read_record,
                text_source="word",
                state=Question.State.GREEN,
                flags=flags,
                source_anchor_seq=m_info["anchor_seq"],
            )
            if saved_figs:
                question.figure_review = {
                    "status": figure_policy.OK,
                    "source": "human",
                    "reason": "Word 原件内嵌配图直读绑定",
                }
            else:
                fig_rev = figure_policy.stored_or_derived_review(question)
                question.figure_review = fig_rev
                if figure_policy.blocks_approval(fig_rev) and figure_policy.FLAG_NO_FIGURE not in question.flags:
                    question.flags.append(figure_policy.FLAG_NO_FIGURE)

            question.flags = list(dict.fromkeys(question.flags))
            question.state = (
                Question.State.YELLOW
                if (question.flags or figure_policy.blocks_approval(question.figure_review))
                else Question.State.GREEN
            )
            question.save()

        paper.total = paper.questions.count()
        paper.progress = paper.total
        paper.save(update_fields=["total", "progress", "updated_at"])
    return paper


def prepare(paper: Paper, mode: str) -> Paper:
    if mode not in {"manual", "native"}:
        raise ValueError("请选择手工框题或本地文字 PDF")
    plan_initial = paper.processing_plan or {}
    if (
        paper.kind == "docx"
        and mode == "native"
        and not plan_initial.get("cut_only")
        and not plan_initial.get("scan_only")
    ):
        return _prepare_word_direct(paper)
    # Reuse only local rendering/conversion, never pipeline.parse.
    from .pipeline import convert_docx_to_pdf, prepare_photos

    if paper.photos and not paper.render_path:
        prepare_photos(paper)
    if paper.kind == "docx" and not paper.render_path:
        target = Path(settings.DATA_ROOT) / str(paper.pk) / "converted.pdf"
        convert_docx_to_pdf(Path(paper.source_path), target)
        paper.render_path = str(target)
    source, kind, digest = source_images.source_identity(paper)
    paper.pages = imaging.page_sizes(source, kind)
    if not paper.pages:
        raise ValueError("原文件没有有效页面")
    plan = deepcopy(paper.processing_plan or {})
    revision = int(plan.get("revision", 0)) + 1
    plan.update({"schema": 1, "revision": revision, "mode": mode, "render_sha256": digest})
    if mode == "native" and kind == "pdf":
        extracted = native_pdf.extract(source)
        plan["pages"] = extracted["pages"]
    else:
        extracted = {"blocks": []}
        plan["pages"] = [{"page_idx": p["page_idx"], "mode": "manual", "warnings": []} for p in paper.pages]
        if mode == "native":
            plan["warnings"] = ["这份资料没有 PDF 文字层，已保留原页供手工框题。"]
    if mode == "native" and paper.material_type == Paper.MaterialType.BOOK:
        # The exam segmenter assumes monotonically increasing question numbers.
        # A book may restart them in each chapter (or example/exercise scope),
        # so keep its local text as evidence but do not build merged exam cards.
        plan.update(mode="manual", native_book_fallback=True, fallback_reason=BOOK_MANUAL_REASON)
        plan["pages"] = [{**page, "mode": "manual"} for page in plan["pages"]]
    elif mode == "native" and extracted["blocks"]:
        usable = {page["page_idx"] for page in plan["pages"] if page["mode"] == "native"}
        scopes = segment.numbering_scopes(
            paper.pages, [block for block in extracted["blocks"] if block["page_idx"] in usable]
        )
        if len(scopes) > 1:
            # Reuse the existing restart detector before the single-exam
            # segmenter can absorb a later paper into the previous one's tail.
            # Keep suggested_scopes on the plan/structure so UI and external Agents
            # can directly reuse the detected multi-scope boundaries without rescanning.
            plan.update(
                mode="manual",
                native_numbering_fallback=True,
                local_scope_count=len(scopes),
                suggested_scopes=scopes,
                fallback_reason=MULTI_PAPER_MANUAL_REASON,
            )
            plan["pages"] = [{**page, "mode": "manual"} for page in plan["pages"]]

    def _commit_prepare() -> None:
        locked = Paper.objects.select_for_update().get(pk=paper.pk)
        # The intake path is for a new file. Re-preparing an existing task
        # must use select_manual below, never discard blocks or manual cards.
        if locked.questions.exists() or locked.blocks.exists():
            raise ValueError("已有题卡或解析结果，请选择转手工；现有成果不会重新覆盖。")
        plan_copy = deepcopy(plan)
        paper.processing_plan = plan_copy
        paper.status, paper.error = Paper.Status.READY, ""
        save_fields = ["processing_plan", "render_path", "pages", "status", "error", "updated_at"]
        if plan_copy.get("suggested_scopes"):
            paper.structure = {
                **(paper.structure or {}),
                "suggested_scopes": plan_copy["suggested_scopes"],
                "multi_scope_detected": True,
                "source": "native_local",
            }
            save_fields.append("structure")
        paper.save(update_fields=save_fields)
        group = QuestionGroup.objects.create(
            paper=paper,
            title=paper.display_name,
            kind=QuestionGroup.Kind.EXAM if paper.material_type == "exam" else QuestionGroup.Kind.OTHER,
            sequence=0,
            page_start=1,
            page_end=len(paper.pages),
            metadata={"pages": list(range(len(paper.pages))), "source": "manual"},
        )
        if extracted["blocks"]:
            Block.objects.bulk_create([Block(paper=paper, **block) for block in extracted["blocks"]], batch_size=300)
        if extracted["blocks"] and plan_copy["mode"] == "native" and not plan_copy.get("scan_only"):
            # Pure segmentation: gap location and cloud reading are deliberately
            # not called. A scan page remains available for manual completion.
            usable = {p["page_idx"] for p in plan_copy["pages"] if p["mode"] == "native"}
            result = segment.segment(paper.pages, [b for b in extracted["blocks"] if b["page_idx"] in usable])
            items = result.get("questions", [])
            snap_note = _snap_native_cuts(paper, items, result.get("layout"), plan_copy)
            diagnostics, segmentation_flags, messages = _native_segmentation_review(result, extracted["blocks"])
            if snap_note is not None:
                diagnostics.append(snap_note)
            plan_copy["warnings"] = list(dict.fromkeys([*(plan_copy.get("warnings") or []), *messages]))
            created_numbers = set()
            for index, item in enumerate(items):
                if Question.all_objects.filter(paper=paper, group=group, number=item["number"]).exists():
                    continue
                regions = item["regions"]
                start_page = min(region["page_idx"] for region in regions)
                next_page = (
                    min(region["page_idx"] for region in items[index + 1]["regions"])
                    if index + 1 < len(items)
                    else len(paper.pages)
                )
                if any(page not in usable for page in range(start_page, next_page)):
                    # The layout builder omits unreadable slots, so merely
                    # checking its output regions cannot reveal a skipped scan
                    # continuation. A question before that boundary is manual.
                    warning = f"第 {item['number']} 题后方有无法读取的页面，未自动截成不完整题卡；请手工框出全部续页。"
                    plan_copy["warnings"].append(warning)
                    diagnostics.append(
                        {
                            "code": "unreadable_continuation",
                            "question_number": item["number"],
                            "page_indices": [page for page in range(start_page, next_page) if page not in usable],
                            "message": warning,
                        }
                    )
                    continue
                # Do not extend a partial text-layer question onto a scan page.
                if not all(r["page_idx"] in usable for r in regions):
                    warning = (
                        f"第 {item['number']} 题的范围包含无法读取的页面，未自动截成不完整题卡；请手工框出全部续页。"
                    )
                    plan_copy["warnings"].append(warning)
                    diagnostics.append(
                        {
                            "code": "unreadable_continuation",
                            "question_number": item["number"],
                            "page_indices": sorted({r["page_idx"] for r in regions if r["page_idx"] not in usable}),
                            "message": warning,
                        }
                    )
                    continue
                draft = segment._text_in_regions(extracted["blocks"], regions)
                Question.objects.create(
                    paper=paper,
                    group=group,
                    number=item["number"],
                    section=item.get("section", ""),
                    question_type=item.get("question_type", "unknown"),
                    regions=regions,
                    regions_auto=regions,
                    start_source="native",
                    body_mode="source_image",
                    processing_mode="manual",
                    stem=draft,
                    text_source="native",
                    state=Question.State.YELLOW,
                    flags=[
                        "本地文字层切题初稿，请对照原卷确认范围；正文保留原图。",
                        *segmentation_flags.get(item["number"], []),
                    ],
                    source_anchor_seq=item.get("source_anchor_seq"),
                )
                created_numbers.add(item["number"])
            for diagnostic in diagnostics:
                diagnostic["question_created"] = diagnostic.get("question_number") in created_numbers
            plan_copy["segmentation_diagnostics"] = diagnostics
            plan_copy["warnings"] = list(dict.fromkeys(plan_copy["warnings"]))
            paper.total = paper.questions.count()
            paper.progress = paper.total
            paper.processing_plan = plan_copy
            paper.save(update_fields=["total", "progress", "processing_plan", "updated_at"])

    db_retry.run_sqlite_write(_commit_prepare, label="intake_prepare")
    return paper


def prepare_auto(
    paper: Paper, *, allow_cloud: bool = False, cloud_ready: bool = False, vision_ready: bool = False
) -> Paper:
    """Use real local text first; cloud use requires this import's explicit consent.

    A paper whose local attempt produced no card must not arrive at the review
    page looking like a finished one, so it is failed here with the reason the
    teacher needs.  How many questions the sheet *should* have had is not
    guessed: a 答案/解析 section prints the same numbers as the questions, so
    that comparison named missing questions that were never missing.
    """
    from . import pipeline

    try:
        prepare(paper, "native")
    except (word.WordConversionError, OperationalError):
        raise
    except Exception:
        # A damaged text layer or failed segmentation must not make a valid
        # locally viewable original dependent on cloud service recovery.
        paper.refresh_from_db()
        if paper.pages:
            paper = select_manual(paper)
        else:
            prepare(paper, "manual")
    paper.refresh_from_db()
    pre_plan = deepcopy(paper.processing_plan or {})
    single_image_ahead = bool(
        allow_cloud
        and vision_ready
        and paper.kind == "image"
        and len(paper.pages or []) == 1
        and not pre_plan.get("cut_only")
        and not pre_plan.get("scan_only")
        and not paper.questions.exists()
    )
    router_decision = None
    router_plan: dict = {}
    if single_image_ahead:
        # JEV is a routing hint, never a gate.  Call it outside the transaction:
        # a 1-2 second HTTP request must not hold the paper row lock.
        try:
            preview = pipeline.PageStore(paper).load(0)
            if task_router.is_routing_candidate(preview):
                router_decision = task_router.decide(
                    preview, note="用户上传的一份数学资料预览图，可能是截图、照片或整页试卷。"
                )
                router_plan = task_router.route_plan(
                    router_decision, single_image=True, allow_cloud=allow_cloud, cloud_ready=cloud_ready
                )
        except Exception:
            logger.info("task router skipped for paper %s", paper.pk, exc_info=True)
            router_decision = None
            router_plan = {}
        if router_decision:
            logger.info(
                "task router paper=%s route=%s confidence=%.2f multiple=%.2f strong=%.2f",
                paper.pk,
                router_decision.get("route"),
                float(router_decision.get("confidence") or 0),
                float(router_decision.get("multiple_questions") or 0),
                float(router_decision.get("needs_strong_reader") or 0),
            )

    def _commit_auto() -> tuple[Paper, dict]:
        locked = Paper.objects.select_for_update().get(pk=paper.pk)
        plan = deepcopy(locked.processing_plan or {})
        plan.update(requested_mode="auto", cloud_authorized=bool(allow_cloud), auto_fallback=True)
        single_image = bool(
            allow_cloud
            and vision_ready
            and locked.kind == "image"
            and len(locked.pages or []) == 1
            and not plan.get("cut_only")
            and not plan.get("scan_only")
        )
        if router_decision:
            plan["router"] = router_decision
        if router_plan:
            plan["router_plan"] = router_plan
            plan["router_reason"] = str(router_plan.get("why") or "")
        if locked.questions.exists():
            plan["fallback_reason"] = (
                "已从 Word 原件直接提取题面、公式、配图与答案解析，请对照原卷核对。"
                if plan.get("word_direct")
                else "已从本地文字层准备题卡，请对照原卷核对；未切出的页面可手工补充。"
            )
        elif plan.get("scan_only") and locked.blocks.exists():
            # scan_only 模式提取完本地版面块后直接停留 READY，由外部助手自主探查并切题。
            plan["mode"] = "native"
            plan["fallback_reason"] = "已提取本地文字与版面块（scan_only），等待助手探查与切题。"
        elif single_image and router_plan.get("mode") == "manual":
            plan.update(mode="manual", revision=int(plan.get("revision", 0)) + 1)
            plan.pop("mineru_stopped", None)
            plan.pop("fallback_auto_manual", None)
            plan["fallback_reason"] = str(router_plan.get("why") or "自动判断不适合整图识读，保留原页手工框题。")
            plan["pages"] = [{**page, "mode": "manual"} for page in plan.get("pages", [])]
        elif single_image and router_plan.get("mode") == "mineru":
            plan.update(mode="mineru", revision=int(plan.get("revision", 0)) + 1)
            plan.pop("mineru_stopped", None)
            plan.pop("fallback_auto_manual", None)
            plan["fallback_reason"] = str(router_plan.get("why") or "自动判断这是整页扫描，改走 MinerU。")
            locked.status = Paper.Status.QUEUED
        elif single_image:
            # 单张图片（无论电脑截图、手机截图还是复制/拖入的图片文件）统一跳过 MinerU 排队，
            # 先直接整图交由看图模型识读；没有配图的单题直接丢弃并行 MinerU，
            # 带图或多题时再由后台 MinerU 按需补图与收窄每题原图范围。
            plan.update(mode="vision_direct", revision=int(plan.get("revision", 0)) + 1)
            plan.pop("mineru_stopped", None)
            plan.pop("fallback_auto_manual", None)
            plan["figure_followup"] = bool(cloud_ready)
            plan["fallback_reason"] = (
                "单张图片先整图识读；MinerU 后台补原图。" if cloud_ready else "未配 MinerU，先用整张图片识读。"
            )
            if router_plan.get("strong_reader"):
                plan["strong_reader"] = True
                plan["fallback_reason"] = "JEV 判断这张图有多道题，已用更强的读图模型拆题；请核对拆分结果。" + (
                    "MinerU 后台补原图。" if cloud_ready else ""
                )
            group = locked.question_groups.order_by("sequence", "id").first()
            if group is None:
                group = QuestionGroup.objects.create(
                    paper=locked,
                    title=locked.display_name,
                    kind=QuestionGroup.Kind.EXAM if locked.material_type == "exam" else QuestionGroup.Kind.OTHER,
                    sequence=0,
                    page_start=1,
                    page_end=1,
                    metadata={"pages": [0], "source": "single_image"},
                )
            Question.objects.create(
                paper=locked,
                group=group,
                number=1,
                section="",
                question_type="unknown",
                regions=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
                regions_auto=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
                start_source="single_image",
                body_mode="text",
                processing_mode="auto",
                state=Question.State.WAITING,
                flags=["单张图片直连看图识读（未经过版面切题），请对照原图核对。"],
            )
            locked.status = Paper.Status.READING
            locked.total = 1
            locked.progress = 0
        elif allow_cloud and cloud_ready:
            plan.update(mode="mineru", revision=int(plan.get("revision", 0)) + 1)
            plan.pop("mineru_stopped", None)
            plan.pop("fallback_auto_manual", None)
            plan["fallback_reason"] = "本地文字层没有可靠题卡，按本次授权尝试已配置的 MinerU。"
            locked.status = Paper.Status.QUEUED
        else:
            plan["mode"] = "manual"
            if plan.get("native_book_fallback"):
                plan["fallback_reason"] = BOOK_MANUAL_REASON
            elif plan.get("native_numbering_fallback"):
                plan["fallback_reason"] = MULTI_PAPER_MANUAL_REASON
            else:
                # 1.12.7：照片本来就没有文字层，说「本地文字层没有可靠题卡」像是在说
                # 老师的材料坏了。材料性质（没文字层）和能力问题（本机切不出题）分开说。
                if locked.kind == "image":
                    plan["fallback_reason"] = (
                        "这份资料是照片，本机没有可用的文字层来切题，已保留原页供手工切题。"
                        if not allow_cloud
                        else "这份资料是照片，本机切不出题；云端切题与识读未就绪，已保留原页供手工切题。"
                    )
                else:
                    plan["fallback_reason"] = (
                        "本地文字层没有可靠题卡，已保留原页供手工切题。"
                        if not allow_cloud
                        else "当前自动解析服务未就绪，已保留原页供手工切题。"
                    )
            plan["pages"] = [{**page, "mode": "manual"} for page in plan.get("pages", [])]
        locked.processing_plan = plan
        locked.save(update_fields=["processing_plan", "status", "total", "progress", "updated_at"])
        return locked, plan

    paper, plan = db_retry.run_sqlite_write(_commit_auto, label="intake_prepare_auto")
    # 1.25.36：书 / 讲义「保留原页、不自动切题」是预期结果，不该记成失败。
    # 它本来就等着人一题一题框；标成「处理失败」只会让人以为文件有问题。
    book_kept_manual = bool(plan.get("native_book_fallback"))
    if plan.get("mode") not in {"mineru", "vision_direct"} and not book_kept_manual and not plan.get("scan_only"):
        # Nothing will be queued for this run, so the worker never comes back to
        # check it.  The reason the local attempt gave up is the sentence the
        # teacher actually needs, so it is not overwritten by the generic one.
        pipeline._fail_when_nothing_was_cut(
            paper,
            int(plan.get("revision", 0)),
            reason=f"自动切题没有切出任何题目：{plan.get('fallback_reason', '')}".strip(),
        )
        paper.refresh_from_db()
    return paper


def fallback_manual(paper: Paper, revision: int, reason: str) -> bool:
    """Recover one failed automatic run without replacing any successful draft."""
    current = Paper.objects.filter(pk=paper.pk).first()
    if current is None or int((current.processing_plan or {}).get("revision", 0)) != revision:
        return False
    if not current.pages:
        prepare(current, "manual")

        def _commit_after_manual() -> bool:
            locked = Paper.objects.select_for_update().filter(pk=paper.pk).first()
            if locked is None or int((locked.processing_plan or {}).get("revision", 0)) != revision + 1:
                return False
            plan = deepcopy(locked.processing_plan or {})
            plan.update(mode="manual", requested_mode="auto", fallback_reason=reason[:500], fallback_auto_manual=True)
            plan.pop("mineru_stopped", None)
            locked.processing_plan = plan
            locked.save(update_fields=["processing_plan", "updated_at"])
            return True

        if not db_retry.run_sqlite_write(_commit_after_manual, label="fallback_manual_pages"):
            return False
        paper.refresh_from_db()
        return True

    def _commit_fallback() -> bool:
        locked = Paper.objects.select_for_update().filter(pk=paper.pk).first()
        if locked is None or int((locked.processing_plan or {}).get("revision", 0)) != revision:
            return False
        pages = list(range(len(locked.pages)))
        locked = _select_manual_locked(locked, pages, whole=True, user_stopped=False)
        plan = deepcopy(locked.processing_plan or {})
        plan.update(mode="manual", requested_mode="auto", fallback_reason=reason[:500], fallback_auto_manual=True)
        plan.pop("mineru_stopped", None)
        locked.processing_plan = plan
        locked.save(update_fields=["processing_plan", "updated_at"])
        return True

    if not db_retry.run_sqlite_write(_commit_fallback, label="fallback_manual"):
        return False
    paper.refresh_from_db()
    return True


def _select_manual_locked(paper: Paper, pages: list[int], *, whole: bool, user_stopped: bool = False) -> Paper:
    """Invalidate an old generation under its paper lock; keep every result."""
    from . import figure_jobs

    plan = deepcopy(paper.processing_plan or {})
    plan.update(
        {
            "schema": 1,
            "revision": int(plan.get("revision", 0)) + 1,
            "mode": "manual" if whole else plan.get("mode", "mineru"),
        }
    )
    if whole and user_stopped:
        plan["mineru_stopped"] = True
        plan.pop("fallback_auto_manual", None)
    recorded = {item["page_idx"]: item for item in plan.get("pages", [])}
    for page in pages:
        recorded[page] = {**recorded.get(page, {}), "page_idx": page, "mode": "manual"}
    plan["pages"] = [recorded[p] for p in sorted(recorded)]
    paper.processing_plan = plan
    # The new revision is authoritative even if a cloud call cannot be killed.
    if whole or paper.status in {Paper.Status.FAILED, Paper.Status.NEEDS_GROUPING}:
        paper.status, paper.error = Paper.Status.READY, ""
    paper.save(update_fields=["processing_plan", "status", "error", "updated_at"])
    if whole:
        figure_jobs.cancel_for_paper(paper.pk, reason="已切换为手工模式")
    for question in paper.questions.select_for_update():
        if whole or any(r["page_idx"] in pages for r in question.regions):
            was_queued = question.ocr_pending or question.reread_requested
            question.processing_mode = "manual"
            question.content_revision += 1
            question.reread_requested = False
            question.ocr_pending = False
            if question.state in {Question.State.WAITING, Question.State.READING, Question.State.RED}:
                question.state = Question.State.YELLOW
                if not question.stem.strip():
                    question.body_mode = "source_image"
            # The card is no longer waiting for a read, so a last reading failure
            # would keep a “无法读题” sentence on a card that now only needs a
            # human to check the original image.  The record itself stays in
            # ocr_suggestion and in 识读记录.
            if was_queued:
                question.error = ""
            question.save(
                update_fields=[
                    "processing_mode",
                    "content_revision",
                    "reread_requested",
                    "ocr_pending",
                    "state",
                    "body_mode",
                    "error",
                    "updated_at",
                ]
            )
            if not whole:
                figure_jobs.cancel_for_question(question.pk, reason="已切换为手工模式")
    _ensure_manual_group(paper)
    return paper


def _ensure_manual_group(paper: Paper) -> None:
    if paper.pages and not paper.question_groups.exists():
        QuestionGroup.objects.create(
            paper=paper,
            title=paper.display_name,
            sequence=0,
            page_start=1,
            page_end=len(paper.pages),
            metadata={"pages": list(range(len(paper.pages))), "source": "manual"},
        )


def select_manual(paper: Paper, selected_pages: list[int] | None = None) -> Paper:
    """Stop automatic work for a page or task while retaining every draft."""

    def _commit() -> Paper:
        locked = Paper.objects.select_for_update().get(pk=paper.pk)
        pages = list(range(len(locked.pages))) if selected_pages is None else selected_pages
        if not pages or any(type(p) is not int or not 0 <= p < len(locked.pages) for p in pages):
            raise ValueError("页面范围不正确")
        return _select_manual_locked(locked, pages, whole=selected_pages is None, user_stopped=selected_pages is None)

    return db_retry.run_sqlite_write(_commit, label="select_manual")


class ManualSwitchConflict(ValueError):
    """No switch was authorized for the current task generation."""


class ManualPreparationError(RuntimeError):
    """The old cloud task is stopped, but local original pages need repair."""


def _prepare_manual_pages(paper: Paper, revision: int) -> Paper:
    """Prepare missing original pages without replacing old blocks or cards."""
    from . import mineru
    from .pipeline import _set_if_plan_current, convert_docx_to_pdf, prepare_photos

    if paper.photos and not paper.render_path:
        target = Path(settings.DATA_ROOT) / str(paper.pk) / f"pages-manual-{revision}.pdf"
        prepare_photos(paper, revision=revision, render_target=target)
    if paper.kind == "docx" and not paper.render_path:
        # A previous parser may still be converting to converted.pdf. Its
        # local file write must not replace the new manual rendering either.
        target = Path(settings.DATA_ROOT) / str(paper.pk) / f"converted-manual-{revision}.pdf"
        convert_docx_to_pdf(Path(paper.source_path), target)
        if not _set_if_plan_current(paper, revision, render_path=str(target)):
            raise mineru.MineruCancelled
    source, kind, digest = source_images.source_identity(paper)
    pages = imaging.page_sizes(source, kind)
    if not pages:
        raise ValueError("原文件没有有效页面")
    with transaction.atomic():
        current = Paper.objects.select_for_update().get(pk=paper.pk)
        plan = deepcopy(current.processing_plan or {})
        if plan.get("mode") != "manual" or int(plan.get("revision", 0)) != revision:
            raise ManualSwitchConflict("原卷处理方式已发生变化，请刷新后再继续")
        plan.update(
            render_sha256=digest,
            pages=[{"page_idx": page["page_idx"], "mode": "manual", "warnings": []} for page in pages],
        )
        current.pages = pages
        current.processing_plan = plan
        current.status, current.error = Paper.Status.READY, ""
        current.save(update_fields=["pages", "processing_plan", "status", "error", "updated_at"])
        _ensure_manual_group(current)
    return current


def switch_to_manual(paper: Paper, *, expected_revision: int | None = None) -> tuple[Paper, bool]:
    """Stop immediately, then make originals usable for cutting; never read."""
    from . import mineru
    from .pipeline import paper_dir

    with transaction.atomic():
        current = Paper.objects.select_for_update().get(pk=paper.pk)
        if current.archived:
            raise ManualSwitchConflict("请先恢复已归档的试卷，再继续手工切题")
        plan = current.processing_plan or {}
        if plan.get("mode") == "manual" and current.status == Paper.Status.READY and current.pages:
            # A repeated click must not cancel a later manual card reread.
            return current, False
        revision = int(plan.get("revision", 0))
        if expected_revision is not None and expected_revision != revision:
            raise ManualSwitchConflict("原卷处理方式已发生变化，请刷新后再继续")
        current = _select_manual_locked(current, list(range(len(current.pages))), whole=True, user_stopped=True)
        revision = int(current.processing_plan["revision"])
        RegionRead.objects.filter(
            question__paper=current, status__in=[RegionRead.Status.QUEUED, RegionRead.Status.RUNNING]
        ).update(status=RegionRead.Status.FAILED, error="已转为手工切题，原框选识读已停止。", updated_at=timezone.now())
        from . import figure_jobs

        figure_jobs.cancel_for_paper(current.pk, reason="已转为手工切题")
    # Commit cancellation before any rendering. No worker or remote reply is
    # required; callbacks and result writes reject the obsolete revision.
    try:
        (paper_dir(current) / mineru.CANCEL_FILE).write_text("manual", encoding="utf-8")
    except OSError:
        pass
    if current.pages:
        return current, True
    try:
        return _prepare_manual_pages(current, revision), True
    except ManualSwitchConflict:
        raise
    except Exception as exc:
        with transaction.atomic():
            latest = Paper.objects.select_for_update().get(pk=current.pk)
            if int((latest.processing_plan or {}).get("revision", 0)) == revision:
                latest.status = Paper.Status.FAILED
                latest.error = "已停止 MinerU，但原文件暂时无法准备；请检查原件后继续手工切题。"
                latest.save(update_fields=["status", "error", "updated_at"])
        raise ManualPreparationError("已停止 MinerU，但原文件暂时无法准备；请检查原件后继续手工切题。") from exc
