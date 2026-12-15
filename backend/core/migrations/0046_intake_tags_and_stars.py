# 审核页打标签 / 评分要能落库（issue #106）。
#
# 三个字段都是题卡元数据，全部不进 content_hash：改了不生成新版本、不要求重新终审。
# Question 侧是审核期的草稿（那时还没有 PublishedQuestion 快照），
# 入库时由 library.publish 一并带成正式标签关系与 difficulty_stars。

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("core", "0045_whiteboardboard")]

    operations = [
        migrations.AddField(
            model_name="question",
            name="intake_tag_ids",
            field=models.JSONField(blank=True, default=list),
        ),
        migrations.AddField(
            model_name="question",
            name="intake_stars",
            field=models.PositiveSmallIntegerField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="publishedquestion",
            name="difficulty_stars",
            field=models.PositiveSmallIntegerField(blank=True, null=True),
        ),
    ]
