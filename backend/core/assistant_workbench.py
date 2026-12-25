"""助手交上来的东西，和助手领走的活。

1.26.34。两块：

**提案** —— 助手对**已经入库**的题不能直接改字。直接改会把老师打过的勾弄没，
老师还不知道，而且看不出是谁改的。所以助手的改动先落成提案：题面一个字不动，
等老师在题库页「助手工作台」里点「采纳」才真的改；不采纳也要记下来，
同一个助手下次别再提一样的改法。

**租约** —— 助手领走一道活时记下到期时间。助手中途没了（断网、崩了、关掉了），
活自己回到池子里，别的助手能接着领。不记到期时间，这道活会一直占着，别人永远领不走。

这一层只认本机：助手在本机跑，任务、提案、老师的在场都只在本机之间流动。
"""

from __future__ import annotations

import json
import shutil
import uuid
from pathlib import Path

from django.conf import settings
from django.db import transaction
from django.utils import timezone

from . import library, library_solutions
from .models import (
    AssistantProposal,
    LibraryJob,
    LibraryTagSuggestion,
    Paper,
    PublishedQuestion,
    Question,
    TeacherActivity,
)

# 助手领一道活的租约：超时没交回来，活自己回到池子里。
LEASE_SECONDS = 30 * 60
# 老师「在场」的记多久：超过这个时间没动静，就当老师已经离开这道题。
PRESENCE_SECONDS = 5 * 60
# 提案里能动的字段。别的字段助手碰不到。
FACE_KEYS = ("stem", "options", "question_type", "answer", "analysis", "origin")
SOLUTION_ONLY_KEYS = frozenset({"answer", "analysis"})
MAX_TEXT = 20000
MAX_OPTION = 4000
MAX_ORIGIN = 400


class WorkbenchError(ValueError):
    def __init__(self, message, status=409):
        super().__init__(message)
        self.status = status


def _uuid(value, label):
    if not isinstance(value, str):
        raise WorkbenchError(f"请提供有效的{label} ID。", 400)
    try:
        return uuid.UUID(value)
    except ValueError:
        raise WorkbenchError(f"请提供有效的{label} ID。", 400) from None


def _number(value, label):
    """题目的编号是数字，不是 UUID。命令行传过来时可能是字符串。"""
    if isinstance(value, str) and value.strip().isdigit():
        value = int(value.strip())
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise WorkbenchError(f"请提供有效的{label} ID。", 400)
    return value


def _agent(value):
    if not isinstance(value, str):
        raise WorkbenchError("请写清实际助手名称。", 400)
    agent = " ".join(value.split())
    if not agent or len(agent) > 40:
        raise WorkbenchError("助手名称需为 1–40 个字符。", 400)
    return agent


def _text(value, label, maximum, *, empty=False):
    if not isinstance(value, str) or len(value) > maximum:
        raise WorkbenchError(f"{label}格式不正确或超过长度限制（{maximum}）。", 400)
    text = value.strip()
    if not empty and not text:
        raise WorkbenchError(f"请填写{label}。", 400)
    return text


def _live_publication(identity, *, lock=False):
    rows = PublishedQuestion.objects
    if lock:
        rows = rows.select_for_update()
    publication = rows.filter(pk=identity).first()
    if publication is None:
        raise WorkbenchError("找不到这条入库题目。", 404)
    if publication.status != PublishedQuestion.Status.PUBLISHED:
        raise WorkbenchError("这道题已撤回或被新版替代；请按题库里现在的版本重新提。", 409)
    return publication


def _card(publication):
    """题库里那道题背后的题卡。"""
    if not publication.question_id:
        raise WorkbenchError("这条入库题没有对应的题卡，无法核对改动。", 409)
    question = Question.all_objects.select_related("paper", "group").filter(pk=publication.question_id).first()
    if question is None:
        raise WorkbenchError("这条入库题的题卡已经不在了，无法核对改动。", 409)
    return question


def _face(question):
    """题卡上人能看见的那几项。助手能提的，也就是这些。"""
    return {
        "stem": question.stem or "",
        "options": {key: (question.options or {}).get(key, "") for key in library.OPTION_KEYS},
        "question_type": question.question_type or "",
        "answer": question.answer or "",
        "analysis": question.analysis or "",
        "origin": question.origin or "",
    }


def _check_fields(fields):
    """助手交上来的改动：只认这几个字段，值也要像话。"""
    if not isinstance(fields, dict) or not fields:
        raise WorkbenchError(
            "请给出要改的内容（stem、options、question_type、answer、analysis、origin 里的任意几项）。", 400
        )
    unknown = set(fields) - set(FACE_KEYS)
    if unknown:
        raise WorkbenchError("这些字段助手改不了：" + "、".join(sorted(unknown)) + "。", 400)
    checked = {}
    for key, value in fields.items():
        if key == "options":
            if not isinstance(value, dict) or set(value) - set(library.OPTION_KEYS):
                raise WorkbenchError("选项只能写 A 到 H。", 400)
            if any(not isinstance(item, str) or len(item) > MAX_OPTION for item in value.values()):
                raise WorkbenchError(f"选项内容过长（最多 {MAX_OPTION} 字）。", 400)
            checked[key] = {name: item.strip() for name, item in value.items()}
        elif key == "origin":
            checked[key] = _text(value, "题源", MAX_ORIGIN, empty=True)
        elif key == "question_type":
            from . import qtypes

            if value not in qtypes.DECIDED_TYPES:
                raise WorkbenchError("题型请用：" + "、".join(qtypes.DECIDED_TYPES) + "。", 400)
            checked[key] = value
        else:
            checked[key] = _text(
                value, "答案" if key == "answer" else "解析" if key == "analysis" else "题干", MAX_TEXT
            )
    return checked


def _in_sync(publication, question):
    """题卡和题库里那道题是不是同一份。"""
    return library.content_hash(library.final_content(question)) == publication.content_hash


# ---------------------------------------------------------------- 租约


def expire_leases():
    """租约到期的活自己回到池子里；别的助手能接着领。"""
    now = timezone.now()
    rows = LibraryJob.objects.filter(
        executor=LibraryJob.Executor.ASSISTANT,
        status__in=(LibraryJob.Status.QUEUED, LibraryJob.Status.RUNNING),
        lease_expires_at__isnull=False,
        lease_expires_at__lte=now,
    )
    count = 0
    for job in rows:
        job.agent = ""
        job.claimed_at = None
        job.lease_expires_at = None
        if job.status == LibraryJob.Status.RUNNING:
            job.status = LibraryJob.Status.QUEUED
        job.save(update_fields=["agent", "claimed_at", "lease_expires_at", "status", "updated_at"])
        count += 1
    return count


def claim(payload):
    """助手领一批活。领到的每一道都带到期时间，助手没了活会自己回来。"""
    if not isinstance(payload, dict):
        raise WorkbenchError("领活格式不正确。", 400)
    agent = _agent(payload.get("agent"))
    limit = payload.get("limit", 10)
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 50:
        raise WorkbenchError("一次最多领 50 道。", 400)
    kinds = payload.get("kinds") or ["tags", "answer"]
    if not isinstance(kinds, list) or not kinds or any(kind not in ("tags", "answer") for kind in kinds):
        raise WorkbenchError("kinds 只能包含 tags 和 answer。", 400)
    ids = payload.get("ids")
    if ids is not None:
        if not isinstance(ids, list) or len(ids) > 500:
            raise WorkbenchError("题目 ID 列表最多 500 条。", 400)
        identities = [_uuid(item, "入库题目") for item in ids]
    else:
        identities = None

    expire_leases()
    now = timezone.now()
    deadline = now + timezone.timedelta(seconds=LEASE_SECONDS)
    rows = (
        LibraryJob.objects.select_for_update()
        .filter(
            executor=LibraryJob.Executor.ASSISTANT,
            status__in=(LibraryJob.Status.QUEUED, LibraryJob.Status.RUNNING),
            kind__in=kinds,
        )
        .select_related("publication")
    )
    if identities is not None:
        rows = rows.filter(publication_id__in=identities)
    claimed = []
    with transaction.atomic():
        for job in rows.order_by("created_at")[:limit]:
            # 别人还占着、租约没到的活，不抢。
            if job.lease_expires_at and job.lease_expires_at > now and job.agent and job.agent != agent:
                continue
            job.agent = agent
            job.claimed_at = now
            job.lease_expires_at = deadline
            job.attempts += 1
            job.save(update_fields=["agent", "claimed_at", "lease_expires_at", "attempts", "updated_at"])
            claimed.append(
                {
                    "job_id": str(job.pk),
                    "publication_id": str(job.publication_id),
                    "kind": job.kind,
                    "fingerprint": job.fingerprint,
                    "solution_scope": job.solution_scope,
                    "number": job.publication.number,
                    "source_filename": job.publication.source_filename,
                    "attempts": job.attempts,
                    "expires_at": deadline.isoformat(),
                }
            )
    return {
        "agent": agent,
        "claimed": claimed,
        "count": len(claimed),
        "lease_seconds": LEASE_SECONDS,
        "message": (
            f"领到 {len(claimed)} 道活。请现在就看原卷把活干完并提交；"
            f"超过 {LEASE_SECONDS // 60} 分钟没交回来，活会回到池子里，别的助手能接着领。"
        ),
    }


def release(payload):
    """助手把活交回池子。别人能接着领。"""
    if not isinstance(payload, dict):
        raise WorkbenchError("交回格式不正确。", 400)
    agent = _agent(payload.get("agent"))
    ids = payload.get("ids")
    if not isinstance(ids, list) or not ids or len(ids) > 500:
        raise WorkbenchError("请给出要交回的任务 ID（最多 500 条）。", 400)
    identities = [_uuid(item, "任务") for item in ids]
    with transaction.atomic():
        rows = list(LibraryJob.objects.select_for_update().filter(pk__in=identities))
        if len(rows) != len(identities):
            raise WorkbenchError("有任务不存在；未交回其他任务。", 404)
        if any(job.agent and job.agent != agent for job in rows):
            raise WorkbenchError("有任务是别的助手领的，未交回。", 409)
        count = 0
        for job in rows:
            if job.status not in (LibraryJob.Status.QUEUED, LibraryJob.Status.RUNNING):
                continue
            job.agent = ""
            job.claimed_at = None
            job.lease_expires_at = None
            if job.status == LibraryJob.Status.RUNNING:
                job.status = LibraryJob.Status.QUEUED
            job.save(update_fields=["agent", "claimed_at", "lease_expires_at", "status", "updated_at"])
            count += 1
    return {"released": count, "agent": agent}


# ---------------------------------------------------------------- 提案


def _change_set(before, after):
    """一次「改法」本身：哪些字段要改成什么。和当时题面长什么样无关。

    这样比较才公平：同一个改法，不管是在题面还是被改过之后的题面上提的，
    都认得出是同一个。
    """
    change = {}
    for key in FACE_KEYS:
        old = before.get(key)
        new = after.get(key)
        if (old or "") != (new or ""):
            change[key] = new
    return change


def _rejected_change(publication, agent, change):
    """这个助手是不是已经提过一模一样的改法、老师没采纳。

    找到了就返回那条被否的提案；没有就返回 None。
    """
    if not change:
        return None
    rows = AssistantProposal.objects.filter(
        publication=publication, agent=agent, status=AssistantProposal.Status.REJECTED
    ).order_by("-decided_at", "-created_at")
    for row in rows:
        if _change_set(row.before or {}, row.payload or {}) == change:
            return row
    return None


def propose(payload):
    """助手交一份题面改动的提案。题面不动，等人点头。"""
    if not isinstance(payload, dict) or "publication_id" not in payload or "agent" not in payload:
        raise WorkbenchError("提交提案需给出入库题目和实际助手名称。", 400)
    identity = _uuid(payload["publication_id"], "入库题目")
    agent = _agent(payload["agent"])
    fields = _check_fields(payload.get("fields"))
    with transaction.atomic():
        publication = _live_publication(identity, lock=True)
        question = _card(publication)
        if not _in_sync(publication, question):
            raise WorkbenchError("题卡后来改过、还没重新入库；请先核对当前题卡并入库，再提改动。", 409)
        fingerprint = library.generation_fingerprint(publication.content or {}, publication.pk)
        before = _face(question)
        proposed = {**before, **fields}
        if "options" in fields:
            # 选项是整体：只给 A，意思是「A 改了，其余照旧」。
            # 直接替换会把 B、C、D 抹掉 —— 老师点采纳就少内容了。
            merged = dict(before.get("options") or {})
            merged.update(fields["options"])
            proposed["options"] = merged
        if proposed == before:
            raise WorkbenchError("提议的改动和题库里现在的一模一样，不用提交。", 400)
        # 同一个助手提过、老师没采纳的同一个改法，别再提一遍：
        # 老师已经说过了，再提只是让待核对里多一条噪声。
        refused = _rejected_change(publication, agent, _change_set(before, proposed))
        if refused is not None:
            reason = (refused.message or "").strip()
            if not reason or reason == "老师不采纳这条改动。":
                detail = "你提过这个改法，老师上次没有采纳。"
            else:
                detail = f"你提过这个改法，老师上次没有采纳，理由是：{reason}"
            raise WorkbenchError(detail + " 换个改法再提。", 409)
        # 同一道题只留一条待核对的提案：助手再提一次，以新的一条为准。
        AssistantProposal.objects.filter(publication=publication, status=AssistantProposal.Status.PENDING).update(
            status=AssistantProposal.Status.STALE, message="助手又提了一次，以新的一条为准。", updated_at=timezone.now()
        )
        proposal = AssistantProposal.objects.create(
            publication=publication,
            question=question,
            agent=agent,
            kind=AssistantProposal.Kind.TEXT,
            payload=proposed,
            before=before,
            fingerprint=fingerprint,
            status=AssistantProposal.Status.PENDING,
            message="助手交上来的题面改动，等你点采纳。",
        )
    return {"proposal": proposal_json(proposal), "message": "提案已交上来，题面还没动；等你在题库页点采纳。"}


def _proposal_changed(before: dict | None, after: dict | None) -> list[str]:
    before = before or {}
    after = after or {}
    changed = []
    for key in FACE_KEYS:
        if before.get(key) != after.get(key):
            changed.append(key)
    return changed


def is_solution_only_proposal(proposal: AssistantProposal) -> bool:
    """判断一条提案是否只修改了答案或解析（不动题干、选项、题型和题源）。"""
    changed = _proposal_changed(proposal.before, proposal.payload)
    return bool(changed) and set(changed) <= SOLUTION_ONLY_KEYS


def proposal_json(proposal, *, include_images: bool = False):
    before = proposal.before or {}
    after = proposal.payload or {}
    changed = _proposal_changed(before, after)
    publication = proposal.publication
    data = {
        "id": str(proposal.pk),
        "publication_id": str(publication.pk),
        "question_id": proposal.question_id,
        "number": publication.number,
        "source_filename": publication.source_filename,
        "agent": proposal.agent,
        "kind": proposal.kind,
        "status": proposal.status,
        "message": proposal.message,
        "changed": changed,
        "solution_only": bool(changed) and set(changed) <= SOLUTION_ONLY_KEYS,
        "before": {key: before.get(key) for key in FACE_KEYS},
        "after": {key: after.get(key) for key in FACE_KEYS},
        "created_at": proposal.created_at.isoformat(),
        "decided_at": proposal.decided_at.isoformat() if proposal.decided_at else None,
        "decided_by": proposal.decided_by,
    }
    if include_images:
        data["local_images"] = library.question_image_paths(publication)
    return data


def _apply_solution_proposal(publication: PublishedQuestion, proposal: AssistantProposal):
    """把纯答案/解析提案直接写入版本化解析层（LibrarySolution），不动源题卡、不清通过勾。"""
    extras = publication.extras or {}
    prev_solution_id = str(extras.get("solution_id") or "").strip() or None
    prev_needs_review_id = str(extras.get("solution_needs_review_id") or "").strip() or None
    existing_sol = None
    if prev_solution_id:
        try:
            existing_sol = library_solutions.LibrarySolution.objects.filter(
                pk=uuid.UUID(prev_solution_id), publication=publication
            ).first()
        except ValueError:
            existing_sol = None
    if existing_sol is not None:
        base_answer = existing_sol.answer or ""
        base_analysis = existing_sol.analysis or ""
        base_figures = [
            {key: item[key] for key in ("id", "display_width", "layout", "position", "paragraph") if key in item}
            for item in (existing_sol.figures or [])
            if isinstance(item, dict) and item.get("id")
        ]
        base_revision = str(existing_sol.pk)
    else:
        content = publication.content or {}
        base_answer = str(content.get("answer") or "")
        base_analysis = str(content.get("analysis") or "")
        base_figures = []
        base_revision = None
    changed = set(_proposal_changed(proposal.before, proposal.payload))
    after = proposal.payload or {}
    next_answer = str(after.get("answer") or "") if "answer" in changed else base_answer
    next_analysis = str(after.get("analysis") or "") if "analysis" in changed else base_analysis
    try:
        row = library_solutions.save(
            publication,
            {
                "answer": next_answer,
                "analysis": next_analysis,
                "figures": base_figures,
                "base_revision": base_revision,
                "sync_library": True,
            },
        )
    except library_solutions.SolutionError as error:
        raise WorkbenchError(str(error), error.status) from None
    return row, prev_solution_id, prev_needs_review_id


def _apply_face_proposal(
    question: Question, proposal: AssistantProposal, *, by: str, now, publish: bool = False
) -> tuple[PublishedQuestion | None, bool]:
    from . import views
    from .figure_policy import CONFIRMED_NO_FIGURE, OK, figure_flag

    prev_figures = list(question.figures or [])
    prev_review = dict(question.figure_review) if isinstance(question.figure_review, dict) else {}
    before = _face(question)
    after = proposal.payload or {}
    views._apply_text_edit(
        question, {key: after.get(key, before.get(key)) for key in FACE_KEYS}, ("ai", proposal.agent)
    )
    if publish:
        if question.figures == prev_figures and prev_review.get("status") in {OK, CONFIRMED_NO_FIGURE}:
            question.figure_review = prev_review
            question.flags = [flag for flag in (question.flags or []) if not figure_flag(flag)]
            question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
        question.content_revision += 1
        library.approve(question, now=now, source="ai", agent=by or proposal.agent)
        question.save()
        try:
            updated_pub, created = library.publish(question)
        except ValueError as error:
            raise WorkbenchError(str(error), 409) from None
        return updated_pub, created
    note = f"助手 {proposal.agent} 改了题面，请对照原卷核对后再通过"
    if note not in (question.flags or []):
        question.flags = list(question.flags or []) + [note]
    question.state = Question.State.YELLOW
    question.content_revision += 1
    question.save()
    return None, False


def decide(payload):
    """采纳或不采纳提案。publish=True 时题面提案直接 AI 审核通过并发布新版本。"""
    if not isinstance(payload, dict) or "proposal_id" not in payload:
        raise WorkbenchError("请给出要处理的提案。", 400)
    identity = _uuid(payload["proposal_id"], "提案")
    action = payload.get("action")
    if action not in ("accept", "reject"):
        raise WorkbenchError("action 只能是 accept 或 reject。", 400)
    by = _agent(payload.get("by") or "老师")
    publish = bool(payload.get("publish", False))
    stale_reason = ""
    result = {}
    with transaction.atomic():
        proposal = AssistantProposal.objects.select_for_update().filter(pk=identity).first()
        if proposal is None:
            raise WorkbenchError("找不到这条提案。", 404)
        if proposal.status != AssistantProposal.Status.PENDING:
            raise WorkbenchError("这条提案已经处理过了。", 409)
        publication = _live_publication(proposal.publication_id, lock=True)
        now = timezone.now()
        if action == "reject":
            proposal.status = AssistantProposal.Status.REJECTED
            proposal.decided_by = by
            proposal.decided_at = now
            proposal.message = payload.get("reason") or "老师不采纳这条改动。"
            proposal.save(update_fields=["status", "decided_by", "decided_at", "message", "updated_at"])
            result = {
                "proposal": proposal_json(proposal),
                "applied": False,
                "message": "已记下不采纳；这条不会再出现在待核对里。",
            }
        elif is_solution_only_proposal(proposal):
            if library.generation_fingerprint(publication.content or {}, publication.pk) != proposal.fingerprint:
                stale_reason = "题库里的版本已经变了，这条提议作废；请让助手按现在的版本重提。"
            else:
                row, _prev_sol_id, _prev_review_id = _apply_solution_proposal(publication, proposal)
                proposal.status = AssistantProposal.Status.ACCEPTED
                proposal.decided_by = by
                proposal.decided_at = now
                proposal.message = "已采纳并写入正式题库解析版本；源题卡与原审核状态保持不变。"
                proposal.save(update_fields=["status", "decided_by", "decided_at", "message", "updated_at"])
                result = {
                    "proposal": proposal_json(proposal),
                    "applied": True,
                    "applied_target": "solution",
                    "solution_id": str(row.pk),
                    "message": "已采纳并直接写入正式题库解析，原题卡和审核状态未受影响。",
                }
            if stale_reason:
                proposal.status = AssistantProposal.Status.STALE
                proposal.message = stale_reason
                proposal.decided_at = now
                proposal.save(update_fields=["status", "message", "decided_at", "updated_at"])
        else:
            question = _card(publication)
            if not _in_sync(publication, question):
                stale_reason = "题卡后来改过，这条提议作废；请让助手按现在的题面重提。"
            elif library.generation_fingerprint(publication.content or {}, publication.pk) != proposal.fingerprint:
                stale_reason = "题库里的版本已经变了，这条提议作废；请让助手按现在的版本重提。"
            else:
                updated_pub, created = _apply_face_proposal(question, proposal, by=by, now=now, publish=publish)
                proposal.status = AssistantProposal.Status.ACCEPTED
                proposal.decided_by = by
                proposal.decided_at = now
                if updated_pub is not None:
                    proposal.message = f"已采纳并直接发布到正式题库 v{updated_pub.version}。"
                    proposal.save(update_fields=["status", "decided_by", "decided_at", "message", "updated_at"])
                    result = {
                        "proposal": proposal_json(proposal),
                        "applied": True,
                        "applied_target": "publication",
                        "published": True,
                        "publication_id": str(updated_pub.pk),
                        "version": updated_pub.version,
                        "created": created,
                        "message": f"已采纳并直接发布到正式题库 v{updated_pub.version}（{updated_pub.pk}）。",
                    }
                else:
                    proposal.message = "已采纳；题卡已改成助手提议的样子，卡上留了一条提醒，请对照原卷核对后再通过。"
                    proposal.save(update_fields=["status", "decided_by", "decided_at", "message", "updated_at"])
                    result = {
                        "proposal": proposal_json(proposal),
                        "applied": True,
                        "applied_target": "question",
                        "published": False,
                        "message": "已采纳：题卡改成助手提议的样子，卡上留了提醒；对照原卷核对后再点通过，题库才会更新。",
                    }
            if stale_reason:
                # 作废这件事要留下来，所以先写库，再往外说 —— 不能跟着报错一起回滚。
                proposal.status = AssistantProposal.Status.STALE
                proposal.message = stale_reason
                proposal.decided_at = now
                proposal.save(update_fields=["status", "message", "decided_at", "updated_at"])
    if stale_reason:
        raise WorkbenchError(stale_reason, 409)
    return result


def decide_batch(payload):
    """批量处理待核对提案：可批量采纳或拒绝，含题面/选项/题型/题源改动。"""
    if not isinstance(payload, dict):
        raise WorkbenchError("批量处理格式不正确。", 400)
    action = payload.get("action")
    if action not in ("accept", "reject"):
        raise WorkbenchError("action 只能是 accept 或 reject。", 400)
    by = _agent(payload.get("by") or "老师")
    publish = bool(payload.get("publish", False))
    raw_agent = payload.get("agent")
    agent_filter = _agent(raw_agent) if isinstance(raw_agent, str) and raw_agent.strip() else ""
    scope = payload.get("scope") or "all"
    if scope not in ("all", "solution_only", "face"):
        raise WorkbenchError("scope 只能是 all、solution_only 或 face。", 400)

    raw_ids = payload.get("proposal_ids")
    target_uuids = None
    if raw_ids is not None:
        if not isinstance(raw_ids, list) or not raw_ids or len(raw_ids) > 500:
            raise WorkbenchError("proposal_ids 须为 1–500 条提案编号列表。", 400)
        target_uuids = [_uuid(item, "提案") for item in raw_ids]

    now = timezone.now()
    if action == "reject":
        reason_raw = payload.get("reason")
        if reason_raw is not None and not isinstance(reason_raw, str):
            raise WorkbenchError("拒绝理由必须是文字。", 400)
        message = (reason_raw or "").strip()[:300] or "老师批量清空未采纳。"
        with transaction.atomic():
            rows = AssistantProposal.objects.select_for_update().filter(status=AssistantProposal.Status.PENDING)
            if target_uuids is not None:
                rows = rows.filter(pk__in=target_uuids)
            if agent_filter:
                rows = rows.filter(agent=agent_filter)
            if scope == "all":
                processed = rows.update(
                    status=AssistantProposal.Status.REJECTED,
                    decided_by=by,
                    decided_at=now,
                    message=message,
                    updated_at=now,
                )
            else:
                matched_pks = [
                    row.pk
                    for row in rows
                    if (scope == "solution_only" and is_solution_only_proposal(row))
                    or (scope == "face" and not is_solution_only_proposal(row))
                ]
                processed = (
                    AssistantProposal.objects.filter(pk__in=matched_pks).update(
                        status=AssistantProposal.Status.REJECTED,
                        decided_by=by,
                        decided_at=now,
                        message=message,
                        updated_at=now,
                    )
                    if matched_pks
                    else 0
                )
        remaining = proposal_count()
        return {
            "ok": True,
            "action": "reject",
            "processed": processed,
            "applied": 0,
            "stale": 0,
            "batch_id": None,
            "remaining": remaining,
            "message": f"已记下不采纳并清空 {processed} 条待核对提案。",
        }

    applied = stale = 0
    solution_applied = face_applied = 0
    published_ids: list[str] = []
    batch_entries: list[dict] = []
    with transaction.atomic():
        rows = (
            AssistantProposal.objects.select_for_update()
            .filter(status=AssistantProposal.Status.PENDING)
            .select_related("publication")
            .order_by("-created_at", "-id")
        )
        if target_uuids is not None:
            rows = rows.filter(pk__in=target_uuids)
        if agent_filter:
            rows = rows.filter(agent=agent_filter)
        candidates = list(rows)
        if target_uuids is not None and any(
            (scope == "solution_only" and not is_solution_only_proposal(row))
            or (scope == "face" and is_solution_only_proposal(row))
            for row in candidates
        ):
            raise WorkbenchError("筛选范围和指定的提案类型不一致；请调整 scope 或 proposal_ids。", 400)
        if scope == "solution_only":
            candidates = [row for row in candidates if is_solution_only_proposal(row)]
        elif scope == "face":
            candidates = [row for row in candidates if not is_solution_only_proposal(row)]
        pub_ids = {row.publication_id for row in candidates}
        locked_pubs = (
            {pub.pk: pub for pub in PublishedQuestion.objects.select_for_update().filter(pk__in=pub_ids)}
            if pub_ids
            else {}
        )
        face_q_ids = {row.question_id for row in candidates if not is_solution_only_proposal(row)}
        locked_questions = (
            {q.pk: q for q in Question.all_objects.select_for_update().filter(pk__in=face_q_ids)} if face_q_ids else {}
        )
        for proposal in candidates:
            publication = locked_pubs.get(proposal.publication_id)
            if publication is None or publication.status != PublishedQuestion.Status.PUBLISHED:
                proposal.status = AssistantProposal.Status.STALE
                proposal.message = "这道题已撤回或被新版替代；请按题库里现在的版本重新提。"
                proposal.decided_at = now
                proposal.save(update_fields=["status", "message", "decided_at", "updated_at"])
                stale += 1
                continue
            if library.generation_fingerprint(publication.content or {}, publication.pk) != proposal.fingerprint:
                proposal.status = AssistantProposal.Status.STALE
                proposal.message = "题库里的版本已经变了，这条提议作废；请让助手按现在的版本重提。"
                proposal.decided_at = now
                proposal.save(update_fields=["status", "message", "decided_at", "updated_at"])
                stale += 1
                continue
            if is_solution_only_proposal(proposal):
                sol_row, prev_sol_id, prev_review_id = _apply_solution_proposal(publication, proposal)
                proposal.status = AssistantProposal.Status.ACCEPTED
                proposal.decided_by = by
                proposal.decided_at = now
                proposal.message = "已批量采纳并写入正式题库解析版本；源题卡与原审核状态保持不变。"
                proposal.save(update_fields=["status", "decided_by", "decided_at", "message", "updated_at"])
                batch_entries.append(
                    {
                        "publication_id": str(publication.pk),
                        "new_solution_id": str(sol_row.pk),
                        "previous_solution_id": prev_sol_id,
                        "previous_needs_review_id": prev_review_id,
                    }
                )
                solution_applied += 1
                applied += 1
                continue
            question = locked_questions.get(proposal.question_id)
            if question is None:
                stale_reason = "这道题对应的题卡已经不在了，这条提议作废。"
            elif not _in_sync(publication, question):
                stale_reason = "题卡后来改过，这条提议作废；请让助手按现在的题面重提。"
            else:
                stale_reason = ""
            if stale_reason:
                proposal.status = AssistantProposal.Status.STALE
                proposal.message = stale_reason
                proposal.decided_at = now
                proposal.save(update_fields=["status", "message", "decided_at", "updated_at"])
                stale += 1
                continue
            updated_pub, _created = _apply_face_proposal(question, proposal, by=by, now=now, publish=publish)
            proposal.status = AssistantProposal.Status.ACCEPTED
            proposal.decided_by = by
            proposal.decided_at = now
            if updated_pub is not None:
                proposal.message = f"已批量采纳并直接发布到正式题库 v{updated_pub.version}。"
                published_ids.append(str(updated_pub.pk))
            else:
                proposal.message = "已批量采纳；题卡已改成助手提议的样子，卡上留了一条提醒，请对照原卷核对后再通过。"
            proposal.save(update_fields=["status", "decided_by", "decided_at", "message", "updated_at"])
            face_applied += 1
            applied += 1

    batch_id = (
        library_solutions.record_batch(by, f"批量采纳助手解析提案（{len(batch_entries)} 条）", batch_entries)
        if batch_entries
        else None
    )
    remaining = proposal_count()
    return {
        "ok": True,
        "action": "accept",
        "processed": applied + stale,
        "applied": applied,
        "solution_applied": solution_applied,
        "face_applied": face_applied,
        "published": len(published_ids),
        "published_ids": published_ids,
        "stale": stale,
        "batch_id": batch_id,
        "remaining": remaining,
        "message": (
            f"已批量采纳 {applied} 条提案"
            f"（答案解析 {solution_applied} 条，题面/题目内容 {face_applied} 条"
            + (f"，已直接发布 {len(published_ids)} 题" if published_ids else "")
            + "）"
            + (f"（另有 {stale} 条因原题已变更自动标为过期）" if stale else "")
            + "。"
        ),
    }


# ---------------------------------------------------------------- 老师在场


def teacher_now():
    """老师此刻在看哪道题、有没有没保存的改动。"""
    cutoff = timezone.now() - timezone.timedelta(seconds=PRESENCE_SECONDS)
    row = TeacherActivity.objects.filter(updated_at__gte=cutoff).select_related("question", "paper").first()
    if row is None:
        return {"here": False, "message": "老师这会儿没在软件里改题。"}
    return {
        "here": True,
        "paper_id": str(row.paper_id),
        "paper_name": row.paper.display_name if hasattr(row.paper, "display_name") else row.paper.filename,
        "question_id": str(row.question_id),
        "number": row.question.number,
        "state": row.state,
        "state_text": "正在改字（有没保存的改动）" if row.state == "editing" else "正在看这道题",
        "updated_at": row.updated_at.isoformat(),
        "message": "老师正在动这道题，别去领它、也别提改法。",
    }


def set_presence(payload):
    """题库页/审核页报一声：老师此刻在这道题上做什么。"""
    if not isinstance(payload, dict):
        raise WorkbenchError("在场信息格式不正确。", 400)
    identity = payload.get("question_id")
    if identity is None:
        TeacherActivity.objects.all().delete()
        return {"here": False, "message": "老师已经离开软件。"}
    question_id = _number(identity, "题目")
    state = payload.get("state", "viewing")
    if state not in ("viewing", "editing"):
        raise WorkbenchError("state 只能是 viewing 或 editing。", 400)
    question = Question.objects.select_related("paper").filter(pk=question_id).first()
    if question is None:
        raise WorkbenchError("找不到这道题。", 404)
    TeacherActivity.objects.update_or_create(question=question, defaults={"paper": question.paper, "state": state})
    # 别的题上残留的旧记录清掉，免得助手以为老师还在那儿。
    TeacherActivity.objects.exclude(question=question).delete()
    return teacher_now()


def whereami():
    """助手问一句：老师在哪儿、我刚提的有没有被否决。"""
    expire_leases()
    rejected = AssistantProposal.objects.filter(status=AssistantProposal.Status.REJECTED).select_related("publication")[
        :10
    ]
    return {
        "teacher": teacher_now(),
        "rejected": [
            {
                "proposal_id": str(row.pk),
                "publication_id": str(row.publication_id),
                "number": row.publication.number,
                "agent": row.agent,
                "message": row.message,
                "decided_at": row.decided_at.isoformat() if row.decided_at else None,
            }
            for row in rejected
        ],
        "message": "别去动老师正在改的题；不采纳过的改法不要再提一遍。",
    }


# ---------------------------------------------------------------- 工作台


def _parse_proposal_filters(question_id=None, publication_id=None) -> tuple[int | None, uuid.UUID | None]:
    q_filter: int | None = None
    if question_id is not None and str(question_id).strip() != "":
        q_filter = _number(question_id, "题目")
    pub_filter: uuid.UUID | None = None
    if publication_id is not None and str(publication_id).strip() != "":
        raw_pub = str(publication_id).strip()
        try:
            pub_filter = uuid.UUID(raw_pub)
        except ValueError:
            try:
                pub_filter = library.resolve_publication_ref(raw_pub).pk
            except ValueError as exc:
                raise WorkbenchError(str(exc), 400) from None
    return q_filter, pub_filter


def list_proposals(
    *,
    limit: int = 50,
    agent: str = "",
    scope: str = "all",
    status: str = "pending",
    question_id=None,
    publication_id=None,
):
    """按条件列出助手提案（支持 question_id / publication_id / status / agent / scope 过滤）。"""
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 200:
        raise WorkbenchError("一次最多看 200 条。", 400)
    if scope not in ("all", "solution_only", "face"):
        raise WorkbenchError("scope 只能是 all、solution_only 或 face。", 400)
    valid_statuses = {"pending", "accepted", "rejected", "stale", "all"}
    if status not in valid_statuses:
        raise WorkbenchError("status 只能是 pending、accepted、rejected、stale 或 all。", 400)
    q_filter, pub_filter = _parse_proposal_filters(question_id, publication_id)
    agent_filter = " ".join(str(agent or "").split()).strip()

    qs = AssistantProposal.objects.select_related("publication").order_by("-created_at", "-id")
    if status != "all":
        qs = qs.filter(status=status)
    if q_filter is not None:
        qs = qs.filter(question_id=q_filter)
    if pub_filter is not None:
        qs = qs.filter(publication_id=pub_filter)
    if agent_filter:
        qs = qs.filter(agent=agent_filter)

    matched: list[AssistantProposal] = []
    total = 0
    for row in qs:
        sol_only = is_solution_only_proposal(row)
        if scope == "solution_only" and not sol_only:
            continue
        if scope == "face" and sol_only:
            continue
        total += 1
        if len(matched) < limit:
            matched.append(row)

    return {
        "proposals": [proposal_json(row) for row in matched],
        "total": total,
        "shown": len(matched),
        "filters": {
            "status": status,
            "scope": scope,
            "agent": agent_filter,
            "question_id": q_filter,
            "publication_id": str(pub_filter) if pub_filter is not None else None,
        },
    }


def workbench(
    limit=50,
    *,
    agent: str = "",
    scope: str = "all",
    include_images: bool = False,
    question_id=None,
    publication_id=None,
):
    """读取待处理助手提案：一屏看完助手交上来了什么。"""
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 200:
        raise WorkbenchError("一次最多看 200 条。", 400)
    if scope not in ("all", "solution_only", "face"):
        raise WorkbenchError("scope 只能是 all、solution_only 或 face。", 400)
    q_filter, pub_filter = _parse_proposal_filters(question_id, publication_id)
    agent_filter = " ".join(str(agent or "").split()).strip()
    expire_leases()
    now = timezone.now()

    total_pending_proposals = 0
    pending_solution_only = 0
    pending_face = 0
    by_agent_map: dict[str, dict] = {}
    matched_pks: list = []

    pending_rows = AssistantProposal.objects.filter(status=AssistantProposal.Status.PENDING).order_by(
        "-created_at", "-id"
    )
    for pk, row_agent, row_qid, row_pub_id, before, payload in pending_rows.values_list(
        "pk", "agent", "question_id", "publication_id", "before", "payload"
    ):
        total_pending_proposals += 1
        changed = _proposal_changed(before, payload)
        sol_only = bool(changed) and set(changed) <= SOLUTION_ONLY_KEYS
        if sol_only:
            pending_solution_only += 1
        else:
            pending_face += 1
        agent_key = row_agent or "助手"
        bucket = by_agent_map.setdefault(agent_key, {"agent": agent_key, "total": 0, "solution_only": 0, "face": 0})
        bucket["total"] += 1
        if sol_only:
            bucket["solution_only"] += 1
        else:
            bucket["face"] += 1
        if len(matched_pks) < limit:
            if agent_filter and row_agent != agent_filter:
                continue
            if q_filter is not None and row_qid != q_filter:
                continue
            if pub_filter is not None and row_pub_id != pub_filter:
                continue
            if scope == "solution_only" and not sol_only:
                continue
            if scope == "face" and sol_only:
                continue
            matched_pks.append(pk)

    by_agent = sorted(by_agent_map.values(), key=lambda item: (-item["total"], item["agent"]))
    proposals = (
        list(
            AssistantProposal.objects.filter(pk__in=matched_pks)
            .select_related("publication")
            .order_by("-created_at", "-id")
        )
        if matched_pks
        else []
    )
    pending_tags = LibraryTagSuggestion.objects.filter(status=LibraryTagSuggestion.Status.PENDING).count()
    pending_answers = PublishedQuestion.objects.filter(extras__has_key="ai_answer").count()
    running = list(
        LibraryJob.objects.filter(
            executor=LibraryJob.Executor.ASSISTANT,
            status__in=(LibraryJob.Status.QUEUED, LibraryJob.Status.RUNNING),
            lease_expires_at__isnull=False,
            lease_expires_at__gt=now,
        ).select_related("publication")[:limit]
    )
    claimed = LibraryJob.objects.filter(executor=LibraryJob.Executor.ASSISTANT, attempts__gt=0).count()
    done = LibraryJob.objects.filter(executor=LibraryJob.Executor.ASSISTANT, status=LibraryJob.Status.DONE).count()
    rejected = AssistantProposal.objects.filter(status=AssistantProposal.Status.REJECTED).count()
    accepted = AssistantProposal.objects.filter(status=AssistantProposal.Status.ACCEPTED).count()
    return {
        "pending": {
            "text": total_pending_proposals,
            "shown": len(proposals),
            "solution_only": pending_solution_only,
            "face": pending_face,
            "tags": pending_tags,
            "answer": pending_answers,
            "total": total_pending_proposals + pending_tags + pending_answers,
        },
        "by_agent": by_agent,
        "proposals": [proposal_json(row, include_images=include_images) for row in proposals],
        "running": [
            {
                "job_id": str(job.pk),
                "publication_id": str(job.publication_id),
                "number": job.publication.number,
                "kind": job.kind,
                "agent": job.agent,
                "attempts": job.attempts,
                "expires_at": job.lease_expires_at.isoformat() if job.lease_expires_at else None,
                "source_filename": job.publication.source_filename,
            }
            for job in running
        ],
        "counts": {"claimed": claimed, "done": done, "accepted": accepted, "rejected": rejected},
        "teacher": teacher_now(),
        "message": "助手交上来的东西都在这儿；采纳前题面一个字不动。",
    }


def proposal_count():
    return AssistantProposal.objects.filter(status=AssistantProposal.Status.PENDING).count()


# ---------------------------------------------------------------- 清稿图暂存与资料级交接单 (P2)

STAGED_FIGURE_STATUSES = frozenset({"pending", "adopted", "discarded"})
STAGED_FIGURE_ACTIONS = frozenset({"replace", "add"})
STAGED_FIGURE_SLOTS = frozenset({"stem", "A", "B", "C", "D", "E"})
STAGED_FIGURE_EXTENSIONS = frozenset({".png", ".jpg", ".jpeg", ".webp"})
STAGED_FIGURE_MAX_BYTES = 16 * 1024 * 1024


def _is_supported_image_file(path: Path) -> bool:
    try:
        with path.open("rb") as handle:
            head = handle.read(16)
    except OSError:
        return False
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return True
    if head.startswith(b"\xff\xd8\xff"):
        return True
    return len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP"


def _live_publication_for_question(question) -> PublishedQuestion | None:
    if question is None:
        return None
    return (
        PublishedQuestion.objects.filter(question_id=question.pk, status=PublishedQuestion.Status.PUBLISHED)
        .order_by("-version")
        .first()
    )


def _staged_figures_dir(paper_id: uuid.UUID) -> Path:
    return Path(settings.DATA_ROOT) / str(paper_id) / "staged_figures"


def _staged_figures_manifest(paper_id: uuid.UUID) -> Path:
    return Path(settings.DATA_ROOT) / str(paper_id) / "staged_figures.json"


def _load_staged_manifest(paper_id: uuid.UUID) -> list[dict]:
    path = _staged_figures_manifest(paper_id)
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return []
    if isinstance(data, list):
        return [item for item in data if isinstance(item, dict)]
    if isinstance(data, dict) and isinstance(data.get("items"), list):
        return [item for item in data["items"] if isinstance(item, dict)]
    return []


def _save_staged_manifest(paper_id: uuid.UUID, items: list[dict]) -> None:
    path = _staged_figures_manifest(paper_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def stage_figure_restoration(payload: dict) -> dict:
    """暂存一张清稿图供老师并排对照；采纳前绝不改动草稿或入库题面。"""
    if not isinstance(payload, dict):
        raise WorkbenchError("暂存清稿图请求必须是 JSON 对象。", 400)
    action = str(payload.get("action") or "replace").strip().lower()
    if action not in STAGED_FIGURE_ACTIONS:
        raise WorkbenchError("action 只能是 replace 或 add。", 400)
    agent = _agent(payload.get("agent") or "助手")
    note = _text(str(payload.get("note") or ""), "说明", 500, empty=True)
    caption = _text(str(payload.get("caption") or ""), "图题", 300, empty=True)

    raw_staged_path = str(payload.get("staged_path") or "").strip()
    if not raw_staged_path:
        raise WorkbenchError("请提供暂存清稿图路径 staged_path。", 400)
    src_file = Path(raw_staged_path).expanduser()
    if src_file.is_symlink() or not src_file.is_file():
        raise WorkbenchError(f"找不到指定的清稿图文件：{raw_staged_path}", 400)
    ext = src_file.suffix.lower()
    if ext not in STAGED_FIGURE_EXTENSIONS:
        raise WorkbenchError("暂存清稿图仅支持 PNG、JPG、JPEG 或 WebP 格式。", 400)
    try:
        file_size = src_file.stat().st_size
    except OSError:
        raise WorkbenchError(f"无法读取清稿图文件：{raw_staged_path}", 400) from None
    if file_size <= 0 or file_size > STAGED_FIGURE_MAX_BYTES:
        raise WorkbenchError("暂存清稿图为空或超过 16 MiB。", 400)
    if not _is_supported_image_file(src_file):
        raise WorkbenchError("暂存清稿图内容不是有效的 PNG、JPEG 或 WebP 图片。", 400)

    question = None
    publication = None
    raw_pub_id = payload.get("publication_id")
    raw_q_id = payload.get("question_id")
    if raw_pub_id:
        publication = _live_publication(_uuid(str(raw_pub_id), "入库题目"))
        question = _card(publication)
    elif raw_q_id is not None:
        q_id = _number(raw_q_id, "草稿题")
        question = Question.all_objects.select_related("paper").filter(pk=q_id).first()
        if question is None or getattr(question, "deleted_at", None) is not None:
            raise WorkbenchError("找不到对应的草稿题。", 404)
        publication = _live_publication_for_question(question)
    else:
        raise WorkbenchError("请提供 question_id 或 publication_id。", 400)

    paper_id = question.paper_id
    if not paper_id:
        raise WorkbenchError("题目缺少所属资料 ID，无法暂存清稿图。", 409)

    figures = list(question.figures or [])
    figure_index = None
    raw_slot = str(payload.get("slot") or "").strip()
    slot = raw_slot or "stem"
    source_asset = str(payload.get("source_asset") or "").strip()

    if action == "replace":
        raw_idx = payload.get("figure_index")
        if isinstance(raw_idx, str) and raw_idx.strip().isdigit():
            raw_idx = int(raw_idx.strip())
        if isinstance(raw_idx, bool) or not isinstance(raw_idx, int) or raw_idx < 1:
            raise WorkbenchError("replace 模式请提供 1-based 的 figure_index。", 400)
        if raw_idx > len(figures):
            raise WorkbenchError(f"第 {question.number} 题当前只有 {len(figures)} 张配图，没有第 {raw_idx} 张。", 400)
        figure_index = raw_idx
        target_fig = figures[raw_idx - 1] if isinstance(figures[raw_idx - 1], dict) else {}
        if not source_asset:
            source_asset = str(target_fig.get("path") or target_fig.get("image") or target_fig.get("name") or "")
        if not raw_slot and target_fig.get("slot"):
            slot = str(target_fig.get("slot"))
    else:
        if slot not in STAGED_FIGURE_SLOTS:
            raise WorkbenchError("add 模式的 slot 仅支持 stem 或 A–E。", 400)

    stage_id = str(uuid.uuid4())
    data_root = Path(settings.DATA_ROOT).resolve()
    dest_dir = _staged_figures_dir(paper_id)
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_path = dest_dir / f"{stage_id}{ext}"
    if not dest_path.resolve().is_relative_to(data_root):
        raise WorkbenchError("暂存目录异常，未写入文件。", 409)
    shutil.copy2(src_file, dest_path)

    now_iso = timezone.now().isoformat()
    record = {
        "stage_id": stage_id,
        "paper_id": str(paper_id),
        "question_id": question.pk,
        "number": question.number,
        "publication_id": str(publication.pk) if publication is not None else "",
        "figure_index": figure_index,
        "slot": slot,
        "action": action,
        "source_asset": source_asset,
        "staged_path": str(dest_path),
        "agent": agent,
        "note": note,
        "caption": caption,
        "status": "pending",
        "created_at": now_iso,
        "updated_at": now_iso,
        "decided_by": "",
        "decided_at": None,
    }
    items = _load_staged_manifest(paper_id)
    items.append(record)
    _save_staged_manifest(paper_id, items)
    return {"staged": True, "item": record, "message": "清稿图已暂存，采纳前不会改动原图。"}


def list_staged_figures(paper_id: str | uuid.UUID, *, status: str = "pending") -> list[dict]:
    """列出某份资料的暂存清稿图记录。"""
    pid = paper_id if isinstance(paper_id, uuid.UUID) else _uuid(str(paper_id), "资料")
    status_filter = str(status or "pending").strip().lower()
    if status_filter != "all" and status_filter not in STAGED_FIGURE_STATUSES:
        raise WorkbenchError("status 只能是 pending、adopted、discarded 或 all。", 400)
    items = _load_staged_manifest(pid)
    if status_filter == "all":
        return items
    return [item for item in items if str(item.get("status") or "pending") == status_filter]


def decide_staged_figure(stage_id: str, *, paper_id: str | uuid.UUID, action: str = "adopt", by: str = "") -> dict:
    """老师采纳或不采纳暂存清稿图。采纳入库题时返回新版路径提示，不静默覆盖原题。"""
    sid = str(_uuid(str(stage_id), "暂存清稿图"))
    pid = paper_id if isinstance(paper_id, uuid.UUID) else _uuid(str(paper_id), "资料")
    decision = str(action or "").strip().lower()
    if decision not in {"adopt", "discard"}:
        raise WorkbenchError("action 只能是 adopt 或 discard。", 400)
    items = _load_staged_manifest(pid)
    target = next((item for item in items if str(item.get("stage_id")) == sid), None)
    if target is None:
        raise WorkbenchError("找不到这条暂存清稿图记录。", 404)
    if target.get("status") != "pending":
        raise WorkbenchError(f"这条暂存清稿图已处理（{target.get('status')}）。", 409)

    now_iso = timezone.now().isoformat()
    actor = " ".join(str(by or "老师").split())[:40] or "老师"
    if decision == "discard":
        target["status"] = "discarded"
        target["decided_by"] = actor
        target["decided_at"] = now_iso
        target["updated_at"] = now_iso
        _save_staged_manifest(pid, items)
        return {
            "decided": True,
            "action": "discard",
            "applied_mode": "discarded",
            "item": target,
            "message": "已丢弃暂存清稿图，原图保持不变。",
        }

    # adopt
    is_published = bool(target.get("publication_id"))
    question = None
    if not is_published:
        question = Question.all_objects.filter(pk=target.get("question_id")).first()
        if question is None or getattr(question, "deleted_at", None) is not None:
            raise WorkbenchError("对应的草稿题已不存在，无法采纳。", 404)
        live_pub = _live_publication_for_question(question)
        if live_pub is not None:
            is_published = True
            target["publication_id"] = str(live_pub.pk)
    applied_mode = "library_new_version_required" if is_published else "draft_replaced"
    message = (
        "已标记采纳；该题已入库，请通过入库题新版编辑路径替换配图（原版本已保留）。"
        if is_published
        else "已采纳暂存清稿图，可在草稿题卡中直接替换或预览。"
    )
    if not is_published and question is not None:
        figs = list(question.figures or [])
        staged_path = str(target.get("staged_path") or "")
        if target.get("action") == "replace":
            idx = int(target.get("figure_index") or 0) - 1
            if not 0 <= idx < len(figs):
                raise WorkbenchError("目标配图序号已变化，无法自动采纳。", 409)
            fig_obj = dict(figs[idx]) if isinstance(figs[idx], dict) else {}
            fig_obj["staged_restoration_path"] = staged_path
            if target.get("caption"):
                fig_obj["caption"] = target["caption"]
            figs[idx] = fig_obj
        else:
            new_fig = {"slot": target.get("slot") or "stem", "staged_restoration_path": staged_path}
            if target.get("caption"):
                new_fig["caption"] = target["caption"]
            figs.append(new_fig)
        question.figures = figs
        question.save(update_fields=["figures"])

    target["status"] = "adopted"
    target["decided_by"] = actor
    target["decided_at"] = now_iso
    target["updated_at"] = now_iso
    _save_staged_manifest(pid, items)
    return {"decided": True, "action": "adopt", "applied_mode": applied_mode, "item": target, "message": message}


# ---------------------------------------------------------------- 资料级交接单 (P2)


def material_handoff(paper_id: str | uuid.UUID) -> dict:
    """按资料/试卷聚合待审草稿题、存疑项、暂存清稿图与待核对提案，生成一屏交接单。"""
    pid = paper_id if isinstance(paper_id, uuid.UUID) else _uuid(str(paper_id), "资料")
    paper = Paper.objects.filter(pk=pid).first()
    if paper is None:
        raise WorkbenchError("找不到这份资料。", 404)

    questions = [
        q
        for q in Question.all_objects.filter(paper_id=pid).order_by("number", "id")
        if getattr(q, "deleted_at", None) is None
    ]
    published_question_ids = {
        qid
        for qid in PublishedQuestion.objects.filter(
            question__paper_id=pid, status=PublishedQuestion.Status.PUBLISHED
        ).values_list("question_id", flat=True)
        if qid is not None
    }
    pending_drafts: list[dict] = []
    doubt_items: list[dict] = []
    approved_count = 0
    published_count = 0

    for q in questions:
        state = str(getattr(q, "state", "") or "")
        is_approved = bool(getattr(q, "approved", False))
        is_published = q.pk in published_question_ids or bool(getattr(q, "publication_id", None))
        flags = list(getattr(q, "flags", None) or [])
        fig_review = getattr(q, "figure_review", None) or {}
        fig_status = str(fig_review.get("status") or "") if isinstance(fig_review, dict) else ""
        if is_approved:
            approved_count += 1
        if is_published:
            published_count += 1

        stem = str(getattr(q, "stem", "") or "").strip()
        stem_preview = stem[:80] + ("…" if len(stem) > 80 else "")
        issues: list[str] = []
        if flags:
            issues.extend(str(f) for f in flags if f)
        if fig_status in {"blocked_missing", "conflict"}:
            issues.append(f"figure:{fig_status}")

        card_entry = {
            "id": q.pk,
            "number": getattr(q, "number", None),
            "state": state,
            "type": str(getattr(q, "question_type", "") or ""),
            "stem_preview": stem_preview,
            "figures_count": len(getattr(q, "figures", None) or []),
            "flags": flags,
            "issues": issues,
        }
        if not is_approved:
            pending_drafts.append(card_entry)
        if issues or state in {"yellow", "red"}:
            doubt_items.append(card_entry)

    staged_figures = list_staged_figures(pid, status="pending")
    pending_proposals = AssistantProposal.objects.filter(
        status=AssistantProposal.Status.PENDING, publication__question__paper_id=pid
    ).count()

    return {
        "paper": {
            "id": str(paper.pk),
            "name": str(
                getattr(paper, "display_name", "") or getattr(paper, "filename", "") or getattr(paper, "name", "") or ""
            ),
            "status": str(getattr(paper, "status", "") or ""),
            "material_type": str(getattr(paper, "material_type", "") or ""),
            "total_questions": len(questions),
            "draft_count": len(pending_drafts),
            "approved_count": approved_count,
            "published_count": published_count,
            "needs_check_count": len(doubt_items),
        },
        "pending_drafts": pending_drafts,
        "doubt_items": doubt_items,
        "staged_figures": staged_figures,
        "pending_proposals": pending_proposals,
        "summary": {
            "pending_draft_count": len(pending_drafts),
            "doubt_count": len(doubt_items),
            "staged_figure_count": len(staged_figures),
            "pending_proposal_count": pending_proposals,
            "ready_for_approval": bool(pending_drafts) and not doubt_items and not staged_figures,
        },
    }
