# Generated manually to match core.models.WhiteboardBoard (verified via makemigrations --check).

import uuid

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("core", "0044_question_relation")]

    operations = [
        migrations.CreateModel(
            name="WhiteboardBoard",
            fields=[
                ("id", models.UUIDField(default=uuid.uuid4, editable=False, primary_key=True, serialize=False)),
                ("title", models.CharField(blank=True, default="", max_length=200)),
                (
                    "paper_style",
                    models.CharField(
                        choices=[("blank", "空白纸"), ("grid", "方格纸"), ("dot", "点阵纸"), ("ruled", "横线纸")],
                        default="grid",
                        max_length=24,
                    ),
                ),
                ("stroke_count", models.PositiveIntegerField(default=0)),
                ("has_preview", models.BooleanField(default=False)),
                ("companion_state", models.JSONField(blank=True, default=dict)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True, db_index=True)),
                (
                    "publication",
                    models.ForeignKey(
                        blank=True,
                        null=True,
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="whiteboard_boards",
                        to="core.publishedquestion",
                    ),
                ),
            ],
            options={
                "ordering": ["-updated_at", "-created_at", "id"],
                "indexes": [models.Index(fields=["publication", "-updated_at"], name="whiteboard_pub_updated")],
            },
        )
    ]
