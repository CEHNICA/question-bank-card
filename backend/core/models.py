import uuid

from django.db import models


class ActiveQuestionManager(models.Manager):
    """Normal application queries never expose cards placed in the recycle bin."""

    use_in_migrations = True

    def get_queryset(self):
        return super().get_queryset().filter(deleted_at__isnull=True)


class Paper(models.Model):
    """一份上传的试卷。status 走完 queued → parsing → reading → ready。"""

    class MaterialType(models.TextChoices):
        EXAM = "exam", "试卷"
        BOOK = "book", "书籍"

    class Status(models.TextChoices):
        QUEUED = "queued", "排队中"
        PARSING = "parsing", "MinerU 解析中"
        NEEDS_GROUPING = "needs_grouping", "等待确认资料结构"
        SEGMENTING = "segmenting", "切题中"
        READING = "reading", "AI 读题中"
        READY = "ready", "待你终审"
        FAILED = "failed", "失败"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    filename = models.CharField(max_length=255)
    # 人可修改的任务显示名；filename 始终保留最初上传的文件名，方便追溯原卷。
    task_name = models.CharField(max_length=255, blank=True, default="")
    kind = models.CharField(max_length=8)  # pdf | image | docx
    # 资料结构与文件格式分开记录：同样是 PDF，既可能是一份试卷，也可能是一本书。
    material_type = models.CharField(max_length=8, choices=MaterialType.choices, default=MaterialType.EXAM)
    sha256 = models.CharField(max_length=64, db_index=True)
    source_path = models.CharField(max_length=500)  # 上传的原文件
    render_path = models.CharField(max_length=500, blank=True)  # 用于渲染页面的 PDF/图片（docx 转成的 PDF）
    zip_path = models.CharField(max_length=500, blank=True)
    pages = models.JSONField(default=list)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.QUEUED)
    progress = models.PositiveIntegerField(default=0)
    total = models.PositiveIntegerField(default=0)
    error = models.TextField(blank=True)
    notes = models.JSONField(default=list)  # 切题过程中的说明（如"第 5 题由 AI 定位"）
    # 跨文件格式的资料结构判断：suggested_groups、signals 以及人工 confirmed 结果。
    # 不放进 photos，因为 PDF 和书籍同样需要这份可追溯记录。
    structure = models.JSONField(default=dict, blank=True)
    # Local intake is independent of cloud recognition. Per-page decisions and
    # warnings stay with the original document; an empty plan is legacy MinerU.
    processing_plan = models.JSONField(default=dict, blank=True)
    # One compare-and-swap token for original-page layout topology.
    layout_revision = models.PositiveIntegerField(default=0)
    layout_page_epoch = models.PositiveIntegerField(default=0)
    # 手机照片（一张或几张合成一份卷）：
    # {"files": [{"name", "file", "taken", "straightened"}]（选择顺序）, "enhance": 是否做扫描件效果,
    #  "order": 当前第 i 页是 files[order[i]], "mineru_order": 交给 MinerU 时的页序,
    #  "check": 需要人确认页序的原因, "notes": 给人看的处理说明, "manual": 人工调整过页序}
    photos = models.JSONField(default=dict, blank=True)
    imported_from = models.CharField(max_length=80, blank=True)
    # 已入库任务不能破坏来源链；归档只让任务退出日常侧栏，不删除任何原件或题卡。
    archived = models.BooleanField(default=False)
    # 仅从左侧「资料文件夹」树隐藏节点；题目、其他文件夹归属与录入归档状态不受影响。
    folder_hidden = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def save(self, *args, **kwargs):
        # Older pipeline callers hold a Paper loaded before later question
        # saves. A full save must never overwrite the shared CAS counters with
        # that object's stale values. Counter changes use explicit updates.
        if not self._state.adding and kwargs.get("update_fields") is None:
            kwargs["update_fields"] = [
                field.name
                for field in self._meta.concrete_fields
                if not field.primary_key and field.name not in {"layout_revision", "layout_page_epoch"}
            ]
        return super().save(*args, **kwargs)

    class Meta:
        ordering = ["-created_at"]

    @property
    def display_name(self) -> str:
        return self.task_name.strip() or self.filename


class QuestionGroup(models.Model):
    """一份资料中的题号作用域，例如一张试卷、一个章节或一组课后练习。"""

    class Kind(models.TextChoices):
        EXAM = "exam", "试卷"
        CHAPTER = "chapter", "章节"
        EXERCISE = "exercise", "练习"
        EXAMPLE = "example", "例题"
        OTHER = "other", "其他"

    paper = models.ForeignKey(Paper, on_delete=models.CASCADE, related_name="question_groups")
    title = models.CharField(max_length=255)
    kind = models.CharField(max_length=16, choices=Kind.choices, default=Kind.EXAM)
    sequence = models.PositiveIntegerField(default=0)
    # 原 PDF 的一基、闭区间页码；未知时留空，而不是猜测。
    page_start = models.PositiveIntegerField(null=True, blank=True)
    page_end = models.PositiveIntegerField(null=True, blank=True)
    metadata = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def scope_label(self) -> str:
        """题组在原卷上的位置标签，例如「第 3 页 · 第 3 组」。

        题组名必须让老师一眼看出它管的是原卷哪一块。文件名、切片序号
        这类内部标识认不出范围，同一份资料里多个组会长得一模一样。
        """
        pages = sorted({page for page in (self.metadata or {}).get("pages") or [] if type(page) is int})
        if pages:
            first, last = pages[0] + 1, pages[-1] + 1
            page_part = f"第 {first} 页" if first == last else f"第 {first}–{last} 页"
        elif self.page_start and self.page_end:
            first, last = self.page_start, self.page_end
            page_part = f"第 {first} 页" if first == last else f"第 {first}–{last} 页"
        else:
            page_part = ""
        group_part = f"第 {self.sequence + 1} 组"
        return " · ".join(part for part in (page_part, group_part) if part)

    def display_title(self) -> str:
        """显示用的题组名。

        试卷的组名以前直接甩文件名，同一份资料里几个组长得一模一样，
        认不出是哪一块，改用位置标签。教材的章节名（"第三章 · 习题"）
        老师认得出来，保留它，只在认不出时退回位置标签。
        """
        title = (self.title or "").strip()
        label = self.scope_label()
        if self.kind == self.Kind.CHAPTER and title and "章" in title:
            return title
        if label:
            return label
        return title or f"第 {self.sequence + 1} 组"

    class Meta:
        ordering = ["sequence", "id"]
        constraints = [
            models.UniqueConstraint(fields=["paper", "sequence"], name="unique_group_sequence"),
            models.CheckConstraint(
                condition=models.Q(page_start__isnull=True, page_end__isnull=True)
                | models.Q(
                    page_start__isnull=False,
                    page_end__isnull=False,
                    page_start__gte=1,
                    page_end__gte=models.F("page_start"),
                ),
                name="valid_group_page_range",
            ),
        ]


class ImportChunk(models.Model):
    """超长 PDF 的本地分片；分片是处理单元，不是用户侧的新任务。"""

    class Status(models.TextChoices):
        QUEUED = "queued", "等待解析"
        PARSING = "parsing", "解析中"
        PARSED = "parsed", "解析完成"
        FAILED = "failed", "解析失败"

    paper = models.ForeignKey(Paper, on_delete=models.CASCADE, related_name="import_chunks")
    sequence = models.PositiveIntegerField()
    # 原 PDF 的一基、闭区间页码。
    source_page_start = models.PositiveIntegerField()
    source_page_end = models.PositiveIntegerField()
    # 第 i 项是分片内第 i 页对应的原 PDF 页码（一基）；用于合并与来源追溯。
    page_map = models.JSONField(default=list)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.QUEUED)
    sha256 = models.CharField(max_length=64, blank=True, default="")
    artifact_path = models.CharField(max_length=500, blank=True, default="")
    error = models.TextField(blank=True, default="")
    attempts = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["sequence", "id"]
        constraints = [
            models.UniqueConstraint(fields=["paper", "sequence"], name="unique_import_chunk_sequence"),
            models.CheckConstraint(
                condition=models.Q(source_page_start__gte=1, source_page_end__gte=models.F("source_page_start")),
                name="valid_import_chunk_range",
            ),
            models.CheckConstraint(condition=models.Q(sequence__gte=1), name="valid_import_chunk_sequence"),
        ]


class IntakeAgentJob(models.Model):
    """Single-flight, resumable intake. Never store a credential or raw response."""

    paper = models.OneToOneField(Paper, on_delete=models.CASCADE, primary_key=True)
    run = models.UUIDField(default=uuid.uuid4)
    state = models.CharField(max_length=16, db_index=True, default="queued")
    mode = models.CharField(max_length=12)
    source = models.CharField(max_length=64)
    provider_token = models.CharField(max_length=64, blank=True)
    model = models.CharField(max_length=180, blank=True)
    calls = models.PositiveIntegerField(default=0)
    budget = models.PositiveIntegerField(default=0)
    progress = models.PositiveIntegerField(default=0)
    drafts = models.JSONField(default=list)
    report = models.JSONField(default=dict)
    message = models.CharField(max_length=300, blank=True)
    updated_at = models.DateTimeField(auto_now=True)


class Block(models.Model):
    """MinerU 的原始内容块。只用于找题号、大题标题和候选配图，不作为归题单位。"""

    paper = models.ForeignKey(Paper, on_delete=models.CASCADE, related_name="blocks")
    seq = models.PositiveIntegerField()
    type = models.CharField(max_length=40)
    page_idx = models.PositiveIntegerField()
    bbox = models.JSONField(null=True, blank=True)
    text = models.TextField(blank=True)
    # A table MinerU recognised, as its HTML (see core/tables.py).
    html = models.TextField(blank=True, default="")

    class Meta:
        ordering = ["seq"]
        constraints = [models.UniqueConstraint(fields=["paper", "seq"], name="unique_block_seq")]


class Question(models.Model):
    """一张题卡：原卷范围 + AI 最终题面 + 人工终审状态。"""

    class State(models.TextChoices):
        WAITING = "waiting", "等待识读"
        READING = "reading", "识读中"
        GREEN = "green", "自动检查无明显异常"
        YELLOW = "yellow", "请看一眼"
        RED = "red", "识读失败"

    class SourceKind(models.TextChoices):
        EXAMPLE = "example", "例题"
        EXERCISE = "exercise", "练习"
        MANUAL = "manual", "人工补录"
        UNKNOWN = "unknown", "未分类"

    paper = models.ForeignKey(Paper, on_delete=models.CASCADE, related_name="questions")
    # 题号只在题组中用于展示；真正稳定的题源身份与题号、排序和任务改名无关。
    group = models.ForeignKey(QuestionGroup, on_delete=models.SET_NULL, null=True, blank=True, related_name="questions")
    source_key = models.UUIDField(default=uuid.uuid4, editable=False, unique=True)
    # Presentation only: never part of OCR, approval or publication identity.
    color_index = models.PositiveSmallIntegerField(null=True, blank=True, default=None)
    number = models.PositiveIntegerField()
    section = models.CharField(max_length=120, blank=True)
    question_type = models.CharField(max_length=24, default="unknown")
    regions = models.JSONField(default=list)  # [{page_idx, bbox}]，按阅读顺序
    regions_auto = models.JSONField(default=list)
    body_mode = models.CharField(max_length=16, default="text")
    processing_mode = models.CharField(max_length=16, default="auto")
    # Every content gesture invalidates in-flight OCR, including a range edit
    # followed by an edit back to the same coordinates.
    content_revision = models.PositiveIntegerField(default=0)
    ocr_suggestion = models.JSONField(default=dict, blank=True)
    ocr_pending = models.BooleanField(default=False)
    start_source = models.CharField(max_length=16, default="mineru")
    # 题号会在书籍中反复从 1 开始，不能单独充当身份。来源类型与 MinerU
    # 起始块序号共同提供一次解析内稳定、无需模型的匹配锚点。
    source_kind = models.CharField(max_length=16, choices=SourceKind.choices, default=SourceKind.UNKNOWN)
    source_anchor_seq = models.PositiveIntegerField(null=True, blank=True, db_index=True)
    figure_candidates = models.JSONField(default=list)  # [{label, page_idx, bbox, seq}]
    figures = models.JSONField(default=list)  # [{slot, page_idx, bbox, source}]
    # 零额外识别调用的配图核查结果。自动判断和人工“确认无图”都保留理由，便于撤销与追溯。
    figure_review = models.JSONField(default=dict)
    # 识读记录：甲（MiniMax）、乙（第二位读者）、丙（仅分歧时的裁决）。
    read_a = models.JSONField(default=dict)
    read_b = models.JSONField(default=dict)
    read_c = models.JSONField(default=dict)
    stem = models.TextField(blank=True)
    options = models.JSONField(default=dict)
    text_source = models.CharField(max_length=16, blank=True)  # agree | witness | majority | arbiter | single | human
    state = models.CharField(max_length=10, choices=State.choices, default=State.WAITING)
    flags = models.JSONField(default=list)  # 请看一眼的具体原因
    error = models.CharField(max_length=300, blank=True)
    edited = models.BooleanField(default=False)
    approved = models.BooleanField(default=False)
    approved_at = models.DateTimeField(null=True, blank=True)
    # 审批必须绑定到当时实际看过的题面、配图和原卷范围。
    # 只看 approved 布尔值会让“通过后再改字/换图”绕过复核。
    approved_content_hash = models.CharField(max_length=64, blank=True, default="")
    # 谁打的勾：human（人对照原卷确认）或 ai（AI 助手用 tiyouju 命令行打的勾）。
    # AI 通过照常能入库，但在审核页和题库里都和人工通过分开显示。
    approval_source = models.CharField(max_length=8, blank=True, default="")
    approval_agent = models.CharField(max_length=40, blank=True, default="")
    answer = models.TextField(blank=True, default="")
    analysis = models.TextField(blank=True, default="")
    # 题源：教辅里印在题前的出处（“2026山东枣庄滕州二中月考”）。不是题目文字，
    # 组卷打印时不印；为空时不参与审批校验，老题的审批因此不受影响。
    origin = models.CharField(max_length=120, blank=True, default="")
    # 参考讲解链接；属于题卡元数据，不进题面审批哈希。结构见 question_links.py。
    # null=True 只为兼容旧备份包直接插行：老库没有 links 列，导入后先读成空列表。
    links = models.JSONField(default=list, blank=True, null=True)
    # 老师自己起的名称和备注；属于题卡注释，不进题面审批哈希，也不生成新版本。
    display_name = models.CharField(max_length=80, blank=True, default="", null=True)
    note = models.TextField(blank=True, default="", null=True)
    # 审核页顺手打的知识点与评分：审核中的题卡还没有 PublishedQuestion（要等入库才生成
    # 快照），所以先记在草稿上，入库那一下一次性带成正式标签与 difficulty_stars。
    # 两样都是题卡元数据，不进 content_hash：改了不许要求重新终审。
    # intake_tag_ids 存标签目录里的 UUID，入库时才补成 LibraryTagAssignment ——
    # 直接写 extras["tags"] 会在下一次标签投影时被人打的标抹掉（见 library_tagging._sync_projection）。
    intake_tag_ids = models.JSONField(default=list, blank=True)
    intake_stars = models.PositiveSmallIntegerField(null=True, blank=True)
    # 题型是人（或 AI 助手）选定的：重新识读不改它。调整原卷范围时清掉。
    type_locked = models.BooleanField(default=False)
    reread_requested = models.BooleanField(default=False)
    # The latest automatic zoomed recheck of a doubtful card.  The record is
    # display-only audit evidence: the first reading, MinerU witness and text
    # remain separate, and no recheck can approve or publish a card.
    doubt_recheck = models.JSONField(default=dict, blank=True)
    # Review-time deletion is deliberately reversible.  The card itself stays
    # intact so manual edits, approval evidence and publication links survive
    # deletion and undo byte-for-byte.
    deleted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    deletion_batch = models.ForeignKey(
        "QuestionDeletionBatch", on_delete=models.SET_NULL, null=True, blank=True, related_name="questions"
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    objects = ActiveQuestionManager()
    # Cascades, migrations and the recycle-bin API need an unfiltered manager.
    all_objects = models.Manager()

    def save(self, *args, **kwargs):
        old = None
        topology = ("regions", "group_id", "number", "deleted_at")
        if self.pk and not self._state.adding:
            old = type(self).all_objects.filter(pk=self.pk).values(*topology).first()
        if self._state.adding and self.color_index is None:
            from .question_layout import choose_color

            self.color_index = choose_color(self.paper_id, self.regions)
        super().save(*args, **kwargs)
        written = kwargs.get("update_fields")
        changed = old is None or any(
            (written is None or name in written or name.removesuffix("_id") in written)
            and old[name] != getattr(self, name)
            for name in topology
        )
        if changed:
            Paper.objects.filter(pk=self.paper_id).update(layout_revision=models.F("layout_revision") + 1)

    class Meta:
        ordering = ["number", "id"]
        default_manager_name = "objects"
        base_manager_name = "all_objects"
        indexes = [
            models.Index(fields=["paper", "group", "number"], name="question_source_lookup"),
            models.Index(fields=["paper", "group", "source_kind", "source_anchor_seq"], name="question_source_anchor"),
            models.Index(
                fields=["deleted_at"], condition=models.Q(reread_requested=True), name="question_pending_reread"
            ),
        ]


class QuestionDeletionBatch(models.Model):
    """One user deletion gesture; it is the unit used by the Undo action."""

    class Origin(models.TextChoices):
        USER = "user", "人工删除"
        RESEGMENT = "resegment", "重新切题自动排除"
        LAYOUT = "layout", "原卷布局历史"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    paper = models.ForeignKey(Paper, on_delete=models.CASCADE, related_name="question_deletion_batches")
    # Kept even after restoration so retrying the same undo remains idempotent.
    question_ids = models.JSONField(default=list)
    origin = models.CharField(max_length=16, choices=Origin.choices, default=Origin.USER)
    reason = models.CharField(max_length=300, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    restored_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]


class QuestionLayoutOperation(models.Model):
    """A durable, atomic original-page edit and its guarded inverse."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    paper = models.ForeignKey(Paper, on_delete=models.CASCADE, related_name="layout_operations")
    client_request_id = models.UUIDField()
    request_hash = models.CharField(max_length=64)
    kind = models.CharField(max_length=16)
    source_ids = models.JSONField(default=list)
    target_ids = models.JSONField(default=list)
    before_snapshot = models.JSONField(default=dict)
    after_snapshot = models.JSONField(default=dict)
    after_fingerprints = models.JSONField(default=dict)
    after_layout_revision = models.PositiveIntegerField(default=0)
    page_epoch = models.PositiveIntegerField(default=0)
    source_epoch = models.CharField(max_length=64, blank=True)
    deletion_batch = models.ForeignKey(QuestionDeletionBatch, on_delete=models.SET_NULL, null=True, blank=True)
    blocked_reason = models.CharField(max_length=300, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    undone_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        constraints = [models.UniqueConstraint(fields=["paper", "client_request_id"], name="unique_layout_request")]


class PublishedQuestion(models.Model):
    """正式题库中的一条不可变快照。修改后再入库会生成新版本，旧版本标记为已替代。"""

    class Status(models.TextChoices):
        PUBLISHED = "published", "Published"
        SUPERSEDED = "superseded", "Superseded"
        WITHDRAWN = "withdrawn", "Withdrawn"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    question = models.ForeignKey(
        Question, on_delete=models.SET_NULL, null=True, blank=True, related_name="publications"
    )
    paper = models.ForeignKey(Paper, on_delete=models.SET_NULL, null=True, blank=True, related_name="publications")
    source_filename = models.CharField(max_length=255)
    number = models.PositiveIntegerField()
    question_type = models.CharField(max_length=24)
    version = models.PositiveIntegerField()
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.PUBLISHED)
    content = models.JSONField(default=dict)
    content_hash = models.CharField(max_length=64)
    search_text = models.TextField(blank=True)
    # 入库时这一版是谁审核通过的：human 或 ai（见 Question.approval_source）。
    review_source = models.CharField(max_length=8, default="human")
    review_agent = models.CharField(max_length=40, blank=True, default="")
    published_at = models.DateTimeField(auto_now_add=True)
    withdrawn_at = models.DateTimeField(null=True, blank=True)
    # 题面以外、可以随时补的东西：知识点标签、AI 参考答案。它们不属于快照，
    # 改了不出新版本；仅在题面和配图指纹一致时继承，AI 结果仍须人工核对。
    extras = models.JSONField(default=dict, blank=True)
    # 参考讲解链接；随题库快照和备份走，不改变题面版本。
    links = models.JSONField(default=list, blank=True, null=True)
    display_name = models.CharField(max_length=80, blank=True, default="", null=True)
    note = models.TextField(blank=True, default="", null=True)
    # “|集合间的基本关系|全称量词与存在量词|”：按知识点筛选用。
    tags_text = models.TextField(blank=True, default="")
    # Compare-and-swap revision for tag assignments only.
    tag_revision = models.PositiveIntegerField(default=0)
    # 人工评的难度：1–5 星，空=未评。它是题卡属性，不是使用统计（对错率另立表），
    # 因此名字固定叫 difficulty_stars，别再拿 difficulty 字段塞 ★ 或难/中/易文本。
    # 与标签一样属于元数据，不进 content_hash，改了不出新版本、不要求重新终审。
    difficulty_stars = models.PositiveSmallIntegerField(null=True, blank=True)
    # 题库浏览追踪：记录最近一次查看时间与累计查看次数，用于「近 30/60 天浏览 + 不会」等周期复盘。
    # 属于本机使用痕迹而非题面快照，不触发新版本，跟随数据库备份与合并。
    last_viewed_at = models.DateTimeField(null=True, blank=True)
    view_count = models.PositiveIntegerField(default=0, db_default=0)

    class Meta:
        ordering = ["-published_at"]
        constraints = [models.UniqueConstraint(fields=["question", "version"], name="unique_question_version")]
        indexes = [
            models.Index(fields=["status", "-published_at"], name="pubq_status_published_at"),
            models.Index(fields=["status", "paper"], name="pubq_status_paper"),
            models.Index(fields=["status", "question_type"], name="pubq_status_qtype"),
            models.Index(fields=["status", "review_source"], name="pubq_status_review"),
            models.Index(fields=["question", "status"], name="pubq_question_status"),
            models.Index(fields=["status", "number", "-published_at", "-id"], name="pubq_status_display"),
            models.Index(fields=["status", "-last_viewed_at", "-id"], name="pubq_status_last_viewed"),
        ]


class QuestionRelation(models.Model):
    class Type(models.TextChoices):
        GUIDING = "guiding", "引导子问"
        SUBPROBLEM = "subproblem", "分解子题"
        PREREQUISITE = "prerequisite", "前置铺垫"
        VARIANT = "variant", "变式延伸"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    parent = models.ForeignKey(PublishedQuestion, on_delete=models.CASCADE, related_name="child_relations")
    child = models.ForeignKey(PublishedQuestion, on_delete=models.CASCADE, related_name="parent_relations")
    relation_type = models.CharField(max_length=24, choices=Type.choices, default=Type.GUIDING)
    sort_order = models.PositiveIntegerField(default=0)
    note = models.CharField(max_length=200, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["sort_order", "created_at", "id"]
        constraints = [
            models.UniqueConstraint(fields=["parent", "child", "relation_type"], name="unique_question_edge"),
            models.CheckConstraint(condition=~models.Q(parent=models.F("child")), name="no_self_question_edge"),
        ]
        indexes = [models.Index(fields=["parent", "relation_type", "sort_order"], name="question_children_order")]


class LibraryJob(models.Model):
    """绑定入库版本的附加任务；当前助手和可选 API 分开执行。"""

    class Executor(models.TextChoices):
        ASSISTANT = "assistant", "当前 AI 助手"
        API = "api", "独立 API"

    class Kind(models.TextChoices):
        TAGS = "tags", "知识点"
        ANSWER = "answer", "AI 参考答案"

    class Status(models.TextChoices):
        QUEUED = "queued", "排队中"
        RUNNING = "running", "进行中"
        DONE = "done", "完成"
        FAILED = "failed", "失败"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    publication = models.ForeignKey(PublishedQuestion, on_delete=models.CASCADE, related_name="jobs")
    kind = models.CharField(max_length=8, choices=Kind.choices)
    # API default keeps pre-migration automatic jobs out of the assistant inbox.
    executor = models.CharField(max_length=12, choices=Executor.choices, default=Executor.API, db_index=True)
    fingerprint = models.CharField(max_length=64, blank=True, default="")
    api_snapshot = models.JSONField(default=dict, blank=True)
    # Explicit one-off exam suggestions never change the global AI switches or
    # overwrite an existing library answer. The user saves the suggestion later.
    solution_scope = models.BooleanField(default=False)
    # User initiated tag proposals are separate from the legacy global feature
    # switch and from automatic-on-intake tasks.
    tag_scope = models.BooleanField(default=False)
    result = models.JSONField(default=dict, blank=True)
    agent = models.CharField(max_length=120, blank=True, default="")
    # 1.26.34：助手领走一道活时记下到期时间。助手中途没了，活自己回到池子里，
    # 别的助手能接着领；不记到期时间的话，这道活会一直占着，别人永远领不走。
    claimed_at = models.DateTimeField(null=True, blank=True)
    lease_expires_at = models.DateTimeField(null=True, blank=True, db_index=True)
    attempts = models.PositiveIntegerField(default=0)
    priority = models.SmallIntegerField(default=0, db_index=True)
    status = models.CharField(max_length=8, choices=Status.choices, default=Status.QUEUED, db_index=True)
    error = models.CharField(max_length=300, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-priority", "created_at"]
        indexes = [
            models.Index(fields=["executor", "status", "-priority", "created_at"], name="libjob_queue_order_idx")
        ]


class LibraryTagGroup(models.Model):
    """A user-facing collection of tags; groups do not imply question tags."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=100, unique=True)
    color = models.CharField(max_length=16, blank=True, default="")
    position = models.PositiveIntegerField(default=0)
    system_key = models.CharField(max_length=64, null=True, blank=True, default=None, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["position", "name", "id"]


class LibraryTag(models.Model):
    """Stable identity for knowledge, method and user-defined tags."""

    class Kind(models.TextChoices):
        KNOWLEDGE = "knowledge", "知识点"
        METHOD = "method", "解题方法"
        CUSTOM = "custom", "自定义"
        LEGACY = "legacy", "历史标签"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=100)
    kind = models.CharField(max_length=16, choices=Kind.choices, default=Kind.KNOWLEDGE)
    description = models.CharField(max_length=300, blank=True, default="")
    color = models.CharField(max_length=16, blank=True, default="")
    aliases = models.JSONField(default=list, blank=True)
    levels = models.JSONField(default=list, blank=True)
    conditions = models.TextField(blank=True, default="")
    active = models.BooleanField(default=True, db_index=True)
    favorite = models.BooleanField(default=False)
    system_key = models.CharField(max_length=100, null=True, blank=True, default=None, unique=True)
    groups = models.ManyToManyField(LibraryTagGroup, related_name="tags", blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name", "id"]
        constraints = [models.UniqueConstraint(fields=["kind", "name"], name="unique_library_tag_name_kind")]
        indexes = [models.Index(fields=["kind", "active", "name"], name="library_tag_kind_name")]


class LibraryTagRelation(models.Model):
    """Knowledge/method ancestry, distinct from personal tag collections."""

    class Type(models.TextChoices):
        HIERARCHY = "hierarchy", "上下级"
        RELATED_METHOD = "related_method", "相关解题方法"

    parent = models.ForeignKey(LibraryTag, on_delete=models.CASCADE, related_name="outgoing_relations")
    child = models.ForeignKey(LibraryTag, on_delete=models.CASCADE, related_name="incoming_relations")
    relation_type = models.CharField(max_length=20, choices=Type.choices, default=Type.HIERARCHY)

    class Meta:
        ordering = ["relation_type", "parent_id", "child_id"]
        constraints = [
            models.UniqueConstraint(fields=["parent", "child", "relation_type"], name="unique_library_tag_relation"),
            models.CheckConstraint(condition=~models.Q(parent=models.F("child")), name="library_tag_relation_not_self"),
        ]
        indexes = [models.Index(fields=["relation_type", "parent"], name="tag_relation_type_parent")]


class LibraryTagCatalogue(models.Model):
    """Compare-and-swap counter for catalogue edits and AI task snapshots."""

    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    revision = models.PositiveIntegerField(default=1)
    initialized = models.BooleanField(default=False)


class LibraryTagAssignment(models.Model):
    """A formal tag attached to one immutable publication, with its provenance."""

    class Source(models.TextChoices):
        HUMAN = "human", "人工添加"
        AI_ACCEPTED = "ai_accepted", "人工采纳 AI 建议"
        LEGACY_HUMAN = "legacy_human", "旧版人工编辑"
        LEGACY_UNKNOWN = "legacy_unknown", "旧标签待核对"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    publication = models.ForeignKey(PublishedQuestion, on_delete=models.CASCADE, related_name="tag_assignments")
    tag = models.ForeignKey(LibraryTag, on_delete=models.PROTECT, related_name="assignments")
    # {"whole": true} or {"subquestions": ["1", "2"]} for method tags.
    scope = models.JSONField(default=dict, blank=True)
    source = models.CharField(max_length=24, choices=Source.choices, default=Source.HUMAN)
    generation_source = models.CharField(max_length=80, blank=True, default="")
    rationale = models.CharField(max_length=500, blank=True, default="")
    evidence = models.CharField(max_length=500, blank=True, default="")
    needs_review = models.BooleanField(default=False, db_index=True)
    source_snapshot = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["created_at", "id"]
        constraints = [models.UniqueConstraint(fields=["publication", "tag"], name="unique_publication_tag_assignment")]
        indexes = [
            models.Index(fields=["publication", "needs_review"], name="tag_assignment_review"),
            models.Index(fields=["needs_review", "tag", "publication"], name="tag_assign_review_tag_pub"),
        ]


class LibraryTagSuggestion(models.Model):
    """A saved AI proposal. Completion never makes its tags formal by itself."""

    class Status(models.TextChoices):
        QUEUED = "queued", "排队中"
        RUNNING = "running", "生成中"
        PENDING = "pending", "待核对"
        ACCEPTED = "accepted", "已采纳"
        REJECTED = "rejected", "已拒绝"
        NO_MATCH = "no_match", "无合适标签"
        REVIEW = "review", "暂不能判断"
        FAILED = "failed", "生成失败"
        STALE = "stale", "依据已变化"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    job = models.OneToOneField(
        LibraryJob, null=True, blank=True, on_delete=models.SET_NULL, related_name="tag_suggestion"
    )
    publication = models.ForeignKey(PublishedQuestion, on_delete=models.CASCADE, related_name="tag_suggestions")
    question_fingerprint = models.CharField(max_length=64, blank=True, default="")
    taxonomy_revision = models.PositiveIntegerField(default=1)
    catalogue_snapshot = models.JSONField(default=dict, blank=True)
    assignment_revision = models.PositiveIntegerField(default=0)
    prompt_version = models.CharField(max_length=32, default="tags-v2")
    method_source = models.JSONField(default=dict, blank=True)
    suggestions = models.JSONField(default=list, blank=True)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.PENDING, db_index=True)
    message = models.CharField(max_length=500, blank=True, default="")
    generation_source = models.CharField(max_length=80, blank=True, default="")
    resolved_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["publication", "status", "created_at"], name="tag_suggest_pub_state")]


class LibraryTagOperation(models.Model):
    """Auditable tag edit with a guarded inverse for Undo."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    client_request_id = models.UUIDField(unique=True)
    request_hash = models.CharField(max_length=64)
    action = models.CharField(max_length=32)
    publication_ids = models.JSONField(default=list, blank=True)
    before_snapshot = models.JSONField(default=dict, blank=True)
    after_snapshot = models.JSONField(default=dict, blank=True)
    catalogue_revision = models.PositiveIntegerField(default=1)
    undone_at = models.DateTimeField(null=True, blank=True)
    blocked_reason = models.CharField(max_length=300, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at", "-id"]


class MetadataUndoBatch(models.Model):
    """One reversible library-metadata edit (clear AI answers / regroup).

    ``items`` stores the exact before-values so Undo can put them back.  The
    batch itself is the audit record: who ran it, what scope, and when it was
    undone.
    """

    class Kind(models.TextChoices):
        CLEAR_AI_ANSWER = "clear_ai_answer", "清除 AI 参考答案"
        REGROUP = "regroup", "变更题组归属"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    kind = models.CharField(max_length=24, choices=Kind.choices, db_index=True)
    agent = models.CharField(max_length=120, blank=True, default="")
    scope = models.JSONField(default=dict, blank=True)
    items = models.JSONField(default=list, blank=True)
    undone_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at", "-id"]


class AssistantProposal(models.Model):
    """助手交上来的题面改动，等人点头。

    1.26.34：助手对**已经入库**的题不能直接改字 —— 改了就把老师打过的勾弄没了，
    老师还不知道。所以助手的改动先落成提案：题面一个字不动，等老师在题库页
    「助手工作台」里点采纳才真的改；不采纳也要记下来，同一个助手下次别再提一样的改法。
    """

    class Kind(models.TextChoices):
        TEXT = "text", "题面改动"

    class Status(models.TextChoices):
        PENDING = "pending", "待核对"
        ACCEPTED = "accepted", "已采纳"
        REJECTED = "rejected", "不采纳"
        STALE = "stale", "题目已变化"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    publication = models.ForeignKey(PublishedQuestion, on_delete=models.CASCADE, related_name="assistant_proposals")
    question = models.ForeignKey(Question, on_delete=models.CASCADE, related_name="assistant_proposals")
    agent = models.CharField(max_length=120, blank=True, default="")
    kind = models.CharField(max_length=12, choices=Kind.choices, default=Kind.TEXT)
    # 助手提议的题面：{"stem": ..., "options": {...}, "question_type": ..., "answer": ..., "analysis": ...}
    payload = models.JSONField(default=dict, blank=True)
    # 提议时题面长什么样 —— 老师要对着「原来是这样 → 改成这样」看，不是凭空一句「已改」。
    before = models.JSONField(default=dict, blank=True)
    fingerprint = models.CharField(max_length=64, blank=True, default="", db_index=True)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.PENDING, db_index=True)
    message = models.CharField(max_length=300, blank=True, default="")
    decided_by = models.CharField(max_length=120, blank=True, default="")
    decided_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["status", "created_at"], name="assistant_proposal_state")]


class TeacherActivity(models.Model):
    """老师此刻在看哪道题、有没有没保存的改动。

    1.26.34：助手和老师在同一台电脑上干活。助手要知道老师正在动哪道题，就绕开它，
    别在老师改到一半时把这道题领走或提改法。
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    question = models.OneToOneField(Question, on_delete=models.CASCADE, related_name="teacher_activity")
    paper = models.ForeignKey(Paper, on_delete=models.CASCADE, related_name="teacher_activity")
    # viewing = 正在看；editing = 正在改字（有没保存的改动）
    state = models.CharField(max_length=16, default="viewing")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-updated_at"]
        indexes = [models.Index(fields=["paper", "state"], name="teacher_activity_paper")]


class LibrarySolution(models.Model):
    """Immutable user-edited solution, independent of the original publication."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    publication = models.ForeignKey(PublishedQuestion, on_delete=models.CASCADE, related_name="solutions")
    parent = models.ForeignKey("self", on_delete=models.SET_NULL, null=True, blank=True)
    fingerprint = models.CharField(max_length=64)
    answer = models.TextField(blank=True, default="")
    analysis = models.TextField(blank=True, default="")
    figures = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at", "-id"]


class RegionRead(models.Model):
    """框选识读：人在原卷上框出一小块，让读题模型单独读这一块（1.10.2）。

    比如选项 A 被手写的 × 盖住、整题识读把它写错了：框住印刷的那一行，读出来
    的文字由人确认后填进选项 A。网页只排队（网页进程拿不到密钥），后台工作者
    读完写回 ``text``。每道题只保留最近一次。
    """

    class Status(models.TextChoices):
        QUEUED = "queued", "排队中"
        RUNNING = "running", "进行中"
        DONE = "done", "完成"
        FAILED = "failed", "失败"

    question = models.ForeignKey(Question, on_delete=models.CASCADE, related_name="region_reads")
    page_idx = models.PositiveIntegerField()
    bbox = models.JSONField()
    target = models.CharField(max_length=8)
    status = models.CharField(max_length=8, choices=Status.choices, default=Status.QUEUED, db_index=True)
    text = models.TextField(blank=True, default="")
    error = models.CharField(max_length=300, blank=True, default="")
    engine = models.CharField(max_length=80, blank=True, default="")
    # 只读的框选识读定位：排队时的题面基线 + 待人确认的原文片段。
    # 与 text 分开存，定位失败或题面后来变化时仍保留已识读的文字。
    recommendation = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["created_at"]


class RecropOcrJob(models.Model):
    """重框裁剪后的 AI 重识任务：网页进程排队，后台工作者持密钥执行。"""

    class Status(models.TextChoices):
        QUEUED = "queued", "排队中"
        RUNNING = "running", "进行中"
        DONE = "done", "完成"
        FAILED = "failed", "失败"

    publication = models.ForeignKey(PublishedQuestion, on_delete=models.CASCADE, related_name="recrop_ocr_jobs")
    payload = models.JSONField(default=dict, blank=True)
    status = models.CharField(max_length=8, choices=Status.choices, default=Status.QUEUED, db_index=True)
    result = models.JSONField(default=dict, blank=True)
    error = models.CharField(max_length=300, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["created_at"]


class FigureJob(models.Model):
    """持久化的单题后台配图任务（文字先出、配图后置过滤与绑定）。"""

    class Kind(models.TextChoices):
        CLASSIFY_BIND = "classify_bind", "候选图分类与绑定"
        MINERU_FOLLOWUP = "mineru_followup", "后台 MinerU 补图"

    class Status(models.TextChoices):
        QUEUED = "queued", "等待处理"
        RUNNING = "running", "处理中"
        DONE = "done", "已完成"
        FAILED = "failed", "处理失败"
        CANCELLED = "cancelled", "已取消"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    paper = models.ForeignKey(Paper, on_delete=models.CASCADE, related_name="figure_jobs")
    question = models.ForeignKey(Question, on_delete=models.CASCADE, related_name="figure_jobs")
    kind = models.CharField(max_length=24, choices=Kind.choices)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.QUEUED, db_index=True)
    paper_revision = models.PositiveIntegerField(default=0)
    expected_regions_hash = models.CharField(max_length=64, blank=True, default="")
    mineru_authorized = models.BooleanField(default=False)
    vision_authorized = models.BooleanField(default=False)
    payload = models.JSONField(default=dict, blank=True)
    attempts = models.PositiveIntegerField(default=0)
    max_attempts = models.PositiveIntegerField(default=3)
    next_retry_at = models.DateTimeField(null=True, blank=True, db_index=True)
    leased_until = models.DateTimeField(null=True, blank=True)
    error = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["created_at", "id"]
        constraints = [
            models.UniqueConstraint(
                fields=["question"],
                condition=models.Q(status__in=["queued", "running"]),
                name="unique_active_figure_job_per_question",
            )
        ]
        indexes = [models.Index(fields=["paper", "status", "next_retry_at"], name="figurejob_paper_status_retry")]


class DoubtRecheckJob(models.Model):
    """One automatic zoomed re-read for one doubtful card range.

    The fingerprint binds the job to the exact range/version it was queued
    for.  A card may change while the job waits; the old job then cancels
    instead of writing text back to a different range.  The unique constraint
    enforces the promise that a doubtful range is automatically re-read once,
    not in a loop.
    """

    class Status(models.TextChoices):
        QUEUED = "queued", "等待复核"
        RUNNING = "running", "复核中"
        DONE = "done", "复核完成"
        FAILED = "failed", "复核失败"
        CANCELLED = "cancelled", "已取消"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    paper = models.ForeignKey(Paper, on_delete=models.CASCADE, related_name="doubt_recheck_jobs")
    question = models.ForeignKey(Question, on_delete=models.CASCADE, related_name="doubt_recheck_jobs")
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.QUEUED, db_index=True)
    fingerprint = models.CharField(max_length=64)
    content_revision = models.PositiveIntegerField(default=0)
    result = models.JSONField(default=dict, blank=True)
    error = models.CharField(max_length=300, blank=True, default="")
    attempts = models.PositiveIntegerField(default=0)
    max_attempts = models.PositiveIntegerField(default=2)
    leased_until = models.DateTimeField(null=True, blank=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["created_at", "id"]
        constraints = [
            models.UniqueConstraint(fields=["question", "fingerprint"], name="unique_doubt_recheck_per_range")
        ]
        indexes = [
            models.Index(fields=["status", "leased_until"], name="doubt_recheck_claim"),
            models.Index(fields=["paper", "status"], name="doubt_recheck_paper"),
        ]


class WhiteboardBoard(models.Model):
    """Built-in offline whiteboard canvas bound to a question (or standalone scratchpad).

    Vector SVG and optional PNG preview live on disk under
    ``<DATA_ROOT>/whiteboards/<id>/`` so the SQLite database stays fast and compact.
    """

    class PaperStyle(models.TextChoices):
        BLANK = "blank", "空白纸"
        GRID = "grid", "方格纸"
        DOT = "dot", "点阵纸"
        RULED = "ruled", "横线纸"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    publication = models.ForeignKey(
        PublishedQuestion, on_delete=models.CASCADE, null=True, blank=True, related_name="whiteboard_boards"
    )
    title = models.CharField(max_length=200, blank=True, default="")
    paper_style = models.CharField(max_length=24, choices=PaperStyle.choices, default=PaperStyle.GRID)
    stroke_count = models.PositiveIntegerField(default=0)
    has_preview = models.BooleanField(default=False)
    companion_state = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True, db_index=True)

    class Meta:
        ordering = ["-updated_at", "-created_at", "id"]
        indexes = [models.Index(fields=["publication", "-updated_at"], name="whiteboard_pub_updated")]
