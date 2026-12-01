"""Add last_viewed_at and view_count tracking fields on PublishedQuestion."""

from __future__ import annotations

from django.db import migrations, models

# 历史上部分老库在合并/撤销合并或删题组后，可能残留悬空的可空外键（典型如
# core_question.group_id 指向已删除的 core_questiongroup.id）。Django 在 SQLite 上
# 执行任何带 schema 变更的原子迁移时，退出 schema_editor 都会对整库跑
# PRAGMA foreign_key_check，导致老库升级到 0036 时被历史悬空外键拦死。
# 这里在加列之前先把所有 on_delete=SET_NULL 的悬空引用归 NULL（不删任何题卡/入库题），
# 并清理父记录已彻底不存在的衍生/关联孤儿行，使迁移在旧库上也能安全通过。
_NULLABLE_FK_REPAIRS: tuple[tuple[str, str, str], ...] = (
    ("core_question", "group_id", "core_questiongroup"),
    ("core_question", "deletion_batch_id", "core_questiondeletionbatch"),
    ("core_questionlayoutoperation", "deletion_batch_id", "core_questiondeletionbatch"),
    ("core_publishedquestion", "question_id", "core_question"),
    ("core_publishedquestion", "paper_id", "core_paper"),
    ("core_librarysolution", "parent_id", "core_librarysolution"),
    ("core_librarytagsuggestion", "job_id", "core_libraryjob"),
)

_AUXILIARY_CASCADE_REPAIRS: tuple[tuple[str, str, str], ...] = (
    ("core_librarytag_groups", "librarytag_id", "core_librarytag"),
    ("core_librarytag_groups", "librarytaggroup_id", "core_librarytaggroup"),
    ("core_librarytagrelation", "parent_id", "core_librarytag"),
    ("core_librarytagrelation", "child_id", "core_librarytag"),
    ("core_librarytagassignment", "publication_id", "core_publishedquestion"),
    ("core_librarytagassignment", "tag_id", "core_librarytag"),
    ("core_librarytagsuggestion", "publication_id", "core_publishedquestion"),
    ("core_libraryjob", "publication_id", "core_publishedquestion"),
    ("core_assistantproposal", "publication_id", "core_publishedquestion"),
    ("core_assistantproposal", "question_id", "core_question"),
    ("core_teacheractivity", "paper_id", "core_paper"),
    ("core_teacheractivity", "question_id", "core_question"),
    ("core_regionread", "question_id", "core_question"),
    ("core_importchunk", "paper_id", "core_paper"),
    ("core_block", "paper_id", "core_paper"),
    ("core_questionlayoutoperation", "paper_id", "core_paper"),
    ("core_questiondeletionbatch", "paper_id", "core_paper"),
    ("core_questiongroup", "paper_id", "core_paper"),
    ("core_librarysolution", "publication_id", "core_publishedquestion"),
)


def _heal_dangling_foreign_keys(apps, schema_editor) -> None:
    if schema_editor.connection.vendor != "sqlite":
        return
    with schema_editor.connection.cursor() as cursor:
        tables = {
            row[0]
            for row in cursor.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
            if row and row[0]
        }

        def _columns(table: str) -> set[str]:
            return {row[1] for row in cursor.execute(f'PRAGMA table_info("{table}")').fetchall()}

        col_cache: dict[str, set[str]] = {}

        def _has_col(table: str, col: str) -> bool:
            if table not in tables:
                return False
            if table not in col_cache:
                col_cache[table] = _columns(table)
            return col in col_cache[table]

        # 先按 CASCADE 语义清掉指向已删除母卷的题组/删除批次（必须在归 NULL 之前跑，
        # 这样原本指向死题组的题卡也会在下面被一起归 NULL）。
        for table, column, target in _AUXILIARY_CASCADE_REPAIRS:
            if target not in tables or not _has_col(table, column):
                continue
            cursor.execute(
                f'DELETE FROM "{table}" WHERE "{column}" IS NOT NULL AND "{column}" NOT IN (SELECT id FROM "{target}")'
            )

        # 再把所有 SET_NULL 可空外键的悬空值归 NULL，保留题目与入库快照本身。
        for table, column, target in _NULLABLE_FK_REPAIRS:
            if target not in tables or not _has_col(table, column):
                continue
            cursor.execute(
                f'UPDATE "{table}" SET "{column}" = NULL '
                f'WHERE "{column}" IS NOT NULL AND "{column}" NOT IN (SELECT id FROM "{target}")'
            )


class Migration(migrations.Migration):
    dependencies = [("core", "0035_publishedquestion_fts_and_display_index")]

    operations = [
        migrations.RunPython(_heal_dangling_foreign_keys, migrations.RunPython.noop),
        migrations.AddField(
            model_name="publishedquestion", name="last_viewed_at", field=models.DateTimeField(blank=True, null=True)
        ),
        migrations.AddField(
            model_name="publishedquestion",
            name="view_count",
            field=models.PositiveIntegerField(db_default=0, default=0),
        ),
        migrations.AddIndex(
            model_name="publishedquestion",
            index=models.Index(fields=["status", "-last_viewed_at", "-id"], name="pubq_status_last_viewed"),
        ),
    ]
