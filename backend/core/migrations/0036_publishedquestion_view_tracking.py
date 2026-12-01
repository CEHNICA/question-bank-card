"""Add last_viewed_at and view_count tracking fields on PublishedQuestion."""

from __future__ import annotations

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("core", "0035_publishedquestion_fts_and_display_index")]

    operations = [
        migrations.AddField(
            model_name="publishedquestion",
            name="last_viewed_at",
            field=models.DateTimeField(blank=True, null=True),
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
