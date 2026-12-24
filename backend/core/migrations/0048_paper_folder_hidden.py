from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("core", "0047_recropocrjob")]

    operations = [
        migrations.AddField(
            model_name="paper",
            name="folder_hidden",
            field=models.BooleanField(default=False),
        ),
    ]