"""Desktop-package guardrails.  These tests never read the user's real data."""

from __future__ import annotations

import os
import json
import base64
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import start_question_bank as launcher
import internal_runtime

sys.path.insert(0, str(Path(__file__).resolve().parent / "packaging"))
from audit_bundle import BundleAuditError, audit_bundle, audit_installer, find_forbidden_files  # noqa: E402


class BundleAuditTests(unittest.TestCase):
    def make_bundle(self, root: Path) -> Path:
        bundle = root / "QuestionBankCard"
        (bundle / "_internal" / "frontend").mkdir(parents=True)
        (bundle / "QuestionBankCard.exe").write_bytes(b"MZ")
        (bundle / "tiyouju.exe").write_bytes(b"MZ")
        (bundle / "_internal" / "frontend" / "app.js").write_text("safe", encoding="utf-8")
        return bundle

    def test_clean_bundle_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            bundle = self.make_bundle(Path(tmp))
            (bundle / "_internal" / "base_library.zip").write_bytes(b"standard-library")
            certifi = bundle / "_internal" / "certifi" / "cacert.pem"
            certifi.parent.mkdir(parents=True)
            certifi.write_text("-----BEGIN CERTIFICATE-----\npublic CA roots\n", encoding="utf-8")
            licenses = bundle / "THIRD_PARTY_LICENSES" / "example" / "LICENSE.txt"
            licenses.parent.mkdir(parents=True)
            licenses.write_text("A license may document -----BEGIN PRIVATE KEY----- as plain text.", encoding="utf-8")
            audit_bundle(bundle)

    def test_only_blank_docx_dependency_template_is_allowed(self):
        with tempfile.TemporaryDirectory() as tmp:
            bundle = self.make_bundle(Path(tmp))
            template = bundle / "_internal" / "docx" / "templates" / "default.docx"
            template.parent.mkdir(parents=True)
            template.write_bytes(b"public-template")
            private = template.with_name("teacher-paper.docx")
            private.write_bytes(b"private")
            self.assertEqual(find_forbidden_files(bundle), ["_internal/docx/templates/teacher-paper.docx"])
            private.unlink()
            audit_bundle(bundle)

    def test_private_and_runtime_files_are_rejected_case_insensitively(self):
        forbidden = (
            "db.sqlite3",
            "Credentials.DAT",
            "backend/data/paper/source.PDF",
            "backend/runtime/worker.log",
            "backend/backups/pre-migrate.sqlite3",
            ".venv/pyvenv.cfg",
            "backend/tests/test_views.py",
            "backend/__pycache__/views.pyc",
            ".env.local",
            "backend/logs/launcher.log",
            "backend/cache.db",
            "backend/cache.db-wal",
            "backend/cache.db-shm",
            "private/server.key",
            "private/client.pfx",
            "private/client.crt",
            "notes/review.docx",
            ".git/config",
            "snapshot.TGZ",
            "mineru_result.ZIP",
        )
        with tempfile.TemporaryDirectory() as tmp:
            bundle = self.make_bundle(Path(tmp))
            for relative in forbidden:
                path = bundle / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"private")
            self.assertEqual(set(find_forbidden_files(bundle)), {item.replace("\\", "/") for item in forbidden})
            with self.assertRaises(BundleAuditError) as caught:
                audit_bundle(bundle)
            for relative in forbidden:
                self.assertIn(Path(relative).name, str(caught.exception))

    def test_pythonnet_runtime_library_is_not_the_app_runtime_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            bundle = self.make_bundle(Path(tmp))
            library = bundle / "_internal" / "pythonnet" / "runtime" / "Python.Runtime.dll"
            library.parent.mkdir(parents=True)
            library.write_bytes(b"public-runtime")
            self.assertEqual(find_forbidden_files(bundle), [])
            leaked = bundle / "backend" / "runtime" / "worker.log"
            leaked.parent.mkdir(parents=True)
            leaked.write_bytes(b"private")
            self.assertEqual(find_forbidden_files(bundle), ["backend/runtime/worker.log"])

    def test_sensitive_text_is_rejected_without_echoing_secret_content(self):
        sensitive = {
            "config.json": '{"Authorization": "Bearer supersecret0123456789"}',
            "worker.ini": 'api_key = "abcdefghijklmnop1234567890"',
            "private.txt": "-----BEGIN OPENSSH PRIVATE KEY-----\nsecret-key-material",
            "windows-path.txt": r"copied from C:\Users\Alice\Documents\private.pdf",
            "linux-path.txt": "copied from /home/alice/private/data.json",
        }
        with tempfile.TemporaryDirectory() as tmp:
            bundle = self.make_bundle(Path(tmp))
            for relative, content in sensitive.items():
                path = bundle / relative
                path.write_text(content, encoding="utf-8")
            self.assertEqual(set(find_forbidden_files(bundle)), set(sensitive))
            with self.assertRaises(BundleAuditError) as caught:
                audit_bundle(bundle)
            message = str(caught.exception)
            for relative in sensitive:
                self.assertIn(relative, message)
            for secret in ("supersecret0123456789", "abcdefghijklmnop1234567890", "Alice", "alice"):
                self.assertNotIn(secret, message)

    def test_source_code_credential_placeholders_are_not_treated_as_real_secrets(self):
        with tempfile.TemporaryDirectory() as tmp:
            bundle = self.make_bundle(Path(tmp))
            (bundle / "_internal" / "frontend" / "app.js").write_text(
                'headers.Authorization = "Bearer " + token; const api_key = settings.api_key;', encoding="utf-8"
            )
            audit_bundle(bundle)

    def test_missing_main_executable_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            bundle = Path(tmp) / "QuestionBankCard"
            bundle.mkdir()
            with self.assertRaisesRegex(BundleAuditError, "缺少主程序"):
                audit_bundle(bundle)

    def test_the_command_line_for_ai_assistants_ships_with_the_app(self):
        with tempfile.TemporaryDirectory() as tmp:
            bundle = self.make_bundle(Path(tmp))
            (bundle / "tiyouju.exe").unlink()
            with self.assertRaisesRegex(BundleAuditError, "tiyouju.exe"):
                audit_bundle(bundle)
        root = Path(__file__).resolve().parent
        spec = (root / "packaging" / "QuestionBankCard.spec").read_text(encoding="utf-8")
        self.assertRegex(spec, r'cli_analysis = Analysis\(\s*\[str\(PROJECT_ROOT / "tiyouju_cli.py"\)\]')
        self.assertRegex(spec, r'name="tiyouju",[\s\S]*?console=True,')
        # 这条断言真正想守住的是「命令行随应用一起打包」：COLLECT 里先 exe，
        # 再它的二进制，再它的数据文件，最后 cli_exe —— 少任何一段都会让
        # tiyouju.exe 落不进安装目录。
        #
        # 二进制那一段不能写死成 a.binaries：v1.22.0 为了不再捆绑一份系统自带的
        # ucrtbase.dll，把它换成了 app_local_binaries(a)。这里按意图断言，两种写法
        # 都接受，但 COLLECT 必须照旧带上 cli_exe。
        self.assertRegex(
            spec,
            r"coll = COLLECT\(\s*exe,\s*(?:app_local_binaries\(a\)|a\.binaries),"
            r"\s*a\.datas,\s*cli_exe,",
        )
        self.assertIn("onenote_bridge.ps1", spec)
        build = (root / "packaging" / "build.ps1").read_text(encoding="utf-8")
        self.assertIn('$cliVersion.Trim() -ne "tiyouju $Version"', build)
        installer = (root / "packaging" / "installer.iss").read_text(encoding="utf-8")
        # 覆盖安装不再整目录删除 _internal（中断会留下半残运行时）；改为安装前
        # 把旧入口改名 .updating，装完校验运行时并清理残留。
        self.assertNotIn('Type: filesandordirs; Name: "{app}\\_internal"', installer)
        self.assertIn('Type: files; Name: "{app}\\tiyouju.exe.updating"', installer)
        self.assertIn("ParkExecutable('tiyouju.exe')", installer)
        self.assertIn("procedure VerifyInstalledRuntime", installer)

    def test_installer_must_be_a_realistic_windows_executable(self):
        with tempfile.TemporaryDirectory() as tmp:
            installer = Path(tmp) / "TiYouJu-Setup.exe"
            installer.write_bytes(b"MZ" + b"\0" * (1024 * 1024))
            audit_installer(installer)
            installer.write_bytes(b"NO" + b"\0" * (1024 * 1024))
            with self.assertRaisesRegex(BundleAuditError, "PE 文件头"):
                audit_installer(installer)


class DistributionLicenseTests(unittest.TestCase):
    ROOT = Path(__file__).resolve().parent

    def test_complete_license_materials_are_versioned(self):
        self.assertGreater((self.ROOT / "LICENSE").stat().st_size, 30_000)
        license_root = self.ROOT / "THIRD_PARTY_LICENSES"
        expected = {
            "Python-3.12",
            "Django-5.2.17",
            "Pillow-12.3.0",
            "PyMuPDF-MuPDF-1.28.2",
            "pywin32-312",
            "requests-2.34.2",
            "segno-1.6.6",
            "KaTeX-0.18.9",
            "js-draw-1.33.0",
            "PyInstaller-6.22.3",
            "Inno-Setup-7.1.0",
            "packaging-26.3",
            "setuptools-84.0.0",
        }
        self.assertTrue((license_root / "README.md").is_file())
        self.assertTrue(expected.issubset({path.name for path in license_root.iterdir()}))

    def test_build_and_installer_ship_license_materials(self):
        build = (self.ROOT / "packaging" / "build.ps1").read_text(encoding="utf-8")
        installer = (self.ROOT / "packaging" / "installer.iss").read_text(encoding="utf-8")
        source_template = (self.ROOT / "packaging" / "CORRESPONDING_SOURCE.template.txt").read_text(encoding="utf-8")
        self.assertIn("$ThirdPartyLicenses", build)
        self.assertIn("Copy-Item -LiteralPath $ProjectLicense", build)
        self.assertIn("LicenseFile=..\\LICENSE", installer)
        self.assertIn("{app}\\THIRD_PARTY_LICENSES", installer)
        self.assertIn("OutputBaseFilename=TiYouJu-Setup-", installer)
        self.assertIn("'SHA256SUMS.txt'", build)
        self.assertIn("[System.Text.UTF8Encoding]::new($false)", build)
        self.assertNotIn("-Encoding ascii", build)
        self.assertIn("CORRESPONDING_SOURCE.txt", build)
        self.assertIn("CORRESPONDING_SOURCE.template.txt", build)
        self.assertIn("[System.Text.UTF8Encoding]::new($false, $true)", build)
        self.assertIn("题有据 {{VERSION}}——对应源码", source_template)
        self.assertIn("releases/tag/v{{VERSION}}", source_template)
        self.assertIn("question-bank-card-{{VERSION}}-source.zip", source_template)
        self.assertIn("5e0be7908a715aa20333caddd73f1d6f01e4cd0c26e869fa2dd0b7f344da2249", source_template)
        self.assertIn("44075a84e329db55b9bef5f342a70fd26d69e48ad1d33cb89d9664581c641156", source_template)
        self.assertNotIn("é¢˜", source_template)

    def test_rebrand_keeps_upgrade_and_user_data_identity_stable(self):
        build = (self.ROOT / "packaging" / "build.ps1").read_text(encoding="utf-8")
        installer = (self.ROOT / "packaging" / "installer.iss").read_text(encoding="utf-8")
        self.assertIn("[string]$Version = '1.3.0'", build)
        self.assertIn(r"StringStruct('ProductName', '\u9898\u6709\u636e')", build)
        self.assertIn('#define MyAppName "题有据"', installer)
        self.assertIn('#define MyAppExeName "QuestionBankCard.exe"', installer)
        self.assertIn("AppId={{8C1BC21C-A8B7-4E81-9E25-59032D0967D8}", installer)
        self.assertIn("DefaultDirName={localappdata}\\Programs\\QuestionBankCard", installer)
        self.assertIn('Name: "{localappdata}\\QuestionBankCard"', installer)
        self.assertIn("UsePreviousGroup=no", installer)
        self.assertIn('Name: "{userdesktop}\\{#MyLegacyAppName}.lnk"', installer)
        self.assertIn('Type: files; Name: "{userprograms}\\{#MyLegacyAppName}.lnk"', installer)
        self.assertIn('Type: files; Name: "{userprograms}\\{#MyLegacyAppName}\\{#MyLegacyAppName}.lnk"', installer)
        self.assertIn('Type: dirifempty; Name: "{userprograms}\\{#MyLegacyAppName}"', installer)
        self.assertNotIn('Type: filesandordirs; Name: "{userprograms}\\{#MyLegacyAppName}"', installer)
        self.assertIn("CloseApplications=force", installer)
        self.assertIn("taskkill.exe", installer)
        self.assertNotIn("/F /T /IM", installer)
        self.assertIn("function ShouldAutoRelaunch", installer)
        self.assertIn("function PrepareToInstall", installer)


class Utf8ChildProcessTests(unittest.TestCase):
    def test_start_overrides_poisoned_encoding_and_writes_chinese_log(self):
        """Regression test for desktop uploads failing before process_paper ran."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            backend = root / "backend"
            runtime = root / "runtime"
            backend.mkdir()
            (backend / "manage.py").write_text("print('处理试卷：中文文件名.pdf', flush=True)\n", encoding="utf-8")
            poisoned = dict(os.environ)
            poisoned.update({"PYTHONIOENCODING": "ascii", "PYTHONUTF8": "0"})
            with (
                patch.object(launcher, "PYTHON", Path(sys.executable)),
                patch.object(launcher, "BACKEND", backend),
                patch.object(launcher, "RUNTIME", runtime),
            ):
                process, stream = launcher._start(["ignored"], poisoned, "worker.log")
                try:
                    self.assertEqual(process.wait(timeout=15), 0)
                finally:
                    stream.close()
            content = (runtime / "worker.log").read_text(encoding="utf-8")
            self.assertIn("处理试卷：中文文件名.pdf", content)

    @unittest.skipUnless(os.name == "nt", "pythonw.exe is a Windows executable")
    def test_real_pythonw_child_uses_utf8_environment(self):
        pythonw = Path(sys.executable).with_name("pythonw.exe")
        if not pythonw.is_file():
            self.skipTest("pythonw.exe is not installed next to this interpreter")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            script = root / "probe.py"
            log = root / "probe.log"
            script.write_text("print('后台工作者：中文正常', flush=True)\n", encoding="utf-8")
            source = dict(os.environ)
            source.update({"PYTHONIOENCODING": "ascii", "PYTHONUTF8": "0"})
            environment = launcher._child_environment(source)
            with log.open("wb") as output:
                process = subprocess.Popen(
                    [str(pythonw), str(script)],
                    env=environment,
                    stdin=subprocess.DEVNULL,
                    stdout=output,
                    stderr=subprocess.STDOUT,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                )
                self.assertEqual(process.wait(timeout=15), 0)
            self.assertEqual(log.read_text(encoding="utf-8").strip(), "后台工作者：中文正常")

    @unittest.skipUnless(os.name == "nt", "the packaged entry point targets Windows")
    def test_real_pythonw_internal_role_writes_utf8_log(self):
        """Exercise the .pyw dispatcher, not only the environment helper."""
        pythonw = Path(sys.executable).with_name("pythonw.exe")
        if not pythonw.is_file():
            self.skipTest("pythonw.exe is not installed next to this interpreter")
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "internal.log"
            environment = dict(os.environ)
            environment.update({"PYTHONIOENCODING": "ascii", "PYTHONUTF8": "0", "QB_INTERNAL_LOG": str(log)})
            process = subprocess.Popen(
                [
                    str(pythonw),
                    str(Path(__file__).resolve().parent / "app_launcher.pyw"),
                    "--internal-role",
                    "_utf8_probe",
                ],
                cwd=Path(__file__).resolve().parent,
                env=environment,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            self.assertEqual(process.wait(timeout=15), 0)
            self.assertEqual(log.read_text(encoding="utf-8").strip(), "处理试卷 中文文件名.pdf")


class FrozenRuntimeTests(unittest.TestCase):
    def test_child_environment_is_utf8_data_scoped_and_secret_free_by_default(self):
        environment = launcher._child_environment(
            {
                "Path": "kept",
                "PYTHONIOENCODING": "ascii",
                "PYTHONUTF8": "0",
                "MINERU_TOKEN": "private",
                "minimax_api_key": "also-private",
                "SILICONFLOW_API_KEY": "third-private",
            }
        )
        self.assertEqual(environment["Path"], "kept")
        self.assertEqual(environment["PYTHONIOENCODING"], "utf-8")
        self.assertEqual(environment["PYTHONUTF8"], "1")
        self.assertEqual(environment["QB_DATABASE"], str(launcher.DATABASE))
        self.assertEqual(environment["QB_DATA_ROOT"], str(launcher.DATA_ROOT))
        self.assertEqual(environment["QB_FRONTEND_ROOT"], str(launcher.FRONTEND))
        for name in launcher.SECRET_NAMES:
            self.assertNotIn(name.casefold(), {key.casefold() for key in environment})

    def test_keep_secrets_is_explicit(self):
        environment = launcher._child_environment({"MINERU_TOKEN": "private"}, keep_secrets=True)
        self.assertEqual(environment["MINERU_TOKEN"], "private")
        self.assertEqual(environment["PYTHONIOENCODING"], "utf-8")

    def test_frozen_service_command_reenters_current_executable(self):
        executable = r"C:\Program Files\QuestionBankCard\QuestionBankCard.exe"
        with patch.object(launcher, "FROZEN", True), patch.object(launcher.sys, "executable", executable):
            self.assertEqual(
                launcher._service_command("runserver", "127.0.0.1:8768", "--noreload"),
                [executable, "--internal-role", "runserver", "127.0.0.1:8768", "--noreload"],
            )

    def test_frozen_import_separates_read_only_resources_from_user_data(self):
        """Simulate PyInstaller before importing the launcher in an isolated process."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            resources = root / "installed" / "_internal"
            local = root / "LocalAppData"
            executable = root / "installed" / "QuestionBankCard.exe"
            resources.mkdir(parents=True)
            local.mkdir()
            code = "\n".join(
                (
                    "import json, os, sys",
                    f"sys.frozen = True",
                    f"sys._MEIPASS = {str(resources)!r}",
                    f"sys.executable = {str(executable)!r}",
                    f"os.environ['LOCALAPPDATA'] = {str(local)!r}",
                    "os.environ.pop('QB_USER_ROOT', None)",
                    "import start_question_bank as item",
                    "print(json.dumps({name: str(getattr(item, name)) for name in "
                    "['RESOURCE_ROOT', 'PROGRAM_ROOT', 'BACKEND', 'FRONTEND', 'USER_ROOT', "
                    "'DATABASE', 'DATA_ROOT', 'RUNTIME', 'BACKUPS']}))",
                )
            )
            completed = subprocess.run(
                [sys.executable, "-c", code],
                cwd=Path(__file__).resolve().parent,
                env=launcher._child_environment(os.environ),
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                timeout=15,
                check=True,
            )
            paths = {name: Path(value) for name, value in json.loads(completed.stdout).items()}
            self.assertEqual(paths["RESOURCE_ROOT"], resources.resolve())
            self.assertEqual(paths["PROGRAM_ROOT"], executable.resolve().parent)
            self.assertEqual(paths["BACKEND"], resources.resolve() / "backend")
            self.assertEqual(paths["FRONTEND"], resources.resolve() / "frontend")
            expected_user = (local / "QuestionBankCard").resolve()
            self.assertEqual(paths["USER_ROOT"], expected_user)
            for name in ("DATABASE", "DATA_ROOT", "RUNTIME", "BACKUPS"):
                self.assertTrue(paths[name].is_relative_to(expected_user), f"{name} escaped the user data root")
                self.assertFalse(
                    paths[name].is_relative_to(resources.resolve()), f"{name} leaked into install resources"
                )

    def test_internal_runtime_rejects_unlisted_roles(self):
        with self.assertRaisesRegex(ValueError, "不支持的内部角色"):
            internal_runtime._run("arbitrary-command", [])


if __name__ == "__main__":
    unittest.main()


class AgentDocsTests(unittest.TestCase):
    def test_frozen_and_release_skill_selection_is_complete_and_excludes_private_files(self):
        import importlib.util

        location = Path(__file__).resolve().parent / "packaging" / "skill_resources.py"
        spec = importlib.util.spec_from_file_location("qb_skill_resources", location)
        resource = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(resource)
        skill = Path(__file__).resolve().parent / "skills" / "tiyouju"
        selected = {path.relative_to(skill).as_posix() for path in resource.skill_files(skill)}
        expected = {path.relative_to(skill).as_posix() for path in skill.rglob("*") if path.is_file()}
        self.assertEqual(selected, expected)
        with tempfile.TemporaryDirectory() as folder:
            fake = Path(folder)
            for name in expected:
                path = fake / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"public fixture")
            (fake / ".env").write_text("fictional private config")
            (fake / "private.json").write_text("fictional private data")
            actual = {path.relative_to(fake).as_posix() for path in resource.skill_files(fake)}
            self.assertEqual(actual, expected)

    """What an AI assistant reads to install and drive the app stays true."""

    root = Path(__file__).resolve().parent

    def test_installer_script_is_ascii_and_generated(self):
        sys.path.insert(0, str(self.root / "packaging"))
        import make_install_ps1

        script = (self.root / "install.ps1").read_bytes()
        script.decode("ascii")  # PowerShell 5.1 + irm | iex cannot know any other encoding
        self.assertEqual(script, make_install_ps1.render().encode("ascii"), "run packaging/make_install_ps1.py")
        text = script.decode("ascii")
        self.assertIn("Get-FileHash -LiteralPath $setupPath -Algorithm SHA256", text)
        self.assertIn("'/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'", text)
        self.assertIn("before-$version-", text)

    def test_skill_and_agents_name_only_real_commands(self):
        import re
        import tiyouju_cli

        parser = tiyouju_cli.build_parser()
        commands = set(parser._subparsers._group_actions[0].choices)  # noqa: SLF001
        skill = (self.root / "skills" / "tiyouju" / "SKILL.md").read_text(encoding="utf-8")
        self.assertRegex(skill, r"\A---\nname: tiyouju\ndescription: .+\n---\n")
        for name in ("skills/tiyouju/SKILL.md", "skills/tiyouju/references/commands.md", "AGENTS.md"):
            text = (self.root / name).read_text(encoding="utf-8")
            used = set(re.findall(r"tiyouju(?:\.exe)? ([a-z]+(?:-[a-z]+)*)", text)) - {"latest"}
            self.assertTrue(used, name)
            self.assertLessEqual(used, commands, f"{name} mentions {used - commands}")
        readme = (self.root / "README.md").read_text(encoding="utf-8")
        self.assertIn("[安装与使用指南](docs/使用指南.md)", readme)
        guide = (self.root / "docs" / "使用指南.md").read_text(encoding="utf-8")
        self.assertIn("releases/latest/download/install.ps1 | iex", guide)
        self.assertIn("[AGENTS.md](../AGENTS.md)", guide)
        used = set(re.findall(r"tiyouju(?:\.exe)? ([a-z]+(?:-[a-z]+)*)", guide)) - {"latest"}
        self.assertTrue(used)
        self.assertLessEqual(used, commands, f"usage guide mentions {used - commands}")


@unittest.skipUnless(os.name == "nt" and shutil.which("powershell"), "Windows installer verification")
def _remove_tree_with_retry(path: Path, attempts: int = 16) -> None:
    """删临时目录：Windows 上刚跑完的 tiyouju.exe 可能还占着文件（WinError 32）。

    拿不到文件不是测试失败的理由 —— 那不是测试要验的东西，重试几次它自己会松开。
    """
    for attempt in range(attempts):
        try:
            shutil.rmtree(path)
            return
        except FileNotFoundError:
            return
        except PermissionError:
            if attempt == attempts - 1:
                raise
            time.sleep(0.25)


class InstallerReceiptTests(unittest.TestCase):
    """Exercise the generated installer with private temporary app directories.

    The release response is local, downloads are forbidden, and app launch is
    disabled. Tiny test executables have actual Windows version resources.
    """

    @classmethod
    def setUpClass(cls):
        cls.workspace = tempfile.TemporaryDirectory(prefix="tiyouju-installer-test-")
        cls.root = Path(cls.workspace.name).resolve()
        cls.stubs = {}
        for version in ("1.10.13", "1.10.14", "1.10.15", "1.11.18", "1.12", "1.12.0", "1.12.0.1"):
            target = cls.root / f"stub-{version}.exe"
            numeric = ".".join((version.split(".") + ["0"] * 4)[:4])
            source = (
                f'[assembly:System.Reflection.AssemblyFileVersion("{numeric}")]\n'
                f'[assembly:System.Reflection.AssemblyInformationalVersion("{version}")]\n'
                "public class InstallerStub { public static void Main() { "
                f'System.Console.WriteLine("tiyouju {version}"); }} }}'
            )
            command = (
                "Add-Type -TypeDefinition '"
                + source.replace("'", "''")
                + "' -OutputAssembly '"
                + str(target).replace("'", "''")
                + "' -OutputType ConsoleApplication"
            )
            compiled = cls.powershell(command)
            if compiled.returncode or not target.is_file():
                raise AssertionError(f"cannot build isolated test executable: {compiled.stdout}")
            cls.stubs[version] = target

    @classmethod
    def tearDownClass(cls):
        cls.workspace.cleanup()

    @staticmethod
    def powershell(command):
        encoded = base64.b64encode(command.encode("utf-16le")).decode("ascii")
        return subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            encoding="utf-8",
            errors="replace",
            timeout=45,
        )

    def run_case(self, installed, release="1.10.14", cli="1.10.14"):
        temporary = tempfile.mkdtemp(dir=self.root, prefix="case-")
        try:
            app_root = Path(temporary) / "Programs" / "QuestionBankCard"
            app_root.mkdir(parents=True)
            shutil.copyfile(self.stubs[installed], app_root / "QuestionBankCard.exe")
            if cli:
                shutil.copyfile(self.stubs[cli], app_root / "tiyouju.exe")
            installer = Path(__file__).resolve().parent / "install.ps1"
            command = f"""
$ErrorActionPreference = 'Stop'
$env:LOCALAPPDATA = '{temporary.replace("'", "''")}'
$env:TIYOUJU_NO_START = '1'
$env:TIYOUJU_VERSION = ''
$env:TIYOUJU_REINSTALL = ''
function Invoke-RestMethod {{
    return [pscustomobject]@{{ tag_name = 'v{release}'; assets = @([pscustomobject]@{{ name = 'TiYouJu-Setup-{release}.exe' }}) }}
}}
function Invoke-WebRequest {{ throw 'TEST: a download was attempted' }}
function Start-Process {{ throw 'TEST: an app or installer was started' }}
try {{ & '{str(installer).replace("'", "''")}' }}
catch {{ Write-Output $_.Exception.Message; exit 9 }}
"""
            return self.powershell(command)
        finally:
            _remove_tree_with_retry(Path(temporary))

    def test_verified_installation_has_choices_and_invitation(self):
        result = self.run_case("1.10.14")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("题有据已安装并通过核验，版本：1.10.14", result.stdout)
        self.assertIn("安装题有据配套技能", result.stdout)
        self.assertIn("桌面图标要显示还是隐藏", result.stdout)
        self.assertIn("以后有题目或试卷", result.stdout)

    def test_newer_local_version_is_kept(self):
        result = self.run_case("1.10.15", cli="1.10.15")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("已保留本机版本：1.10.15", result.stdout)
        self.assertIn("已安装并通过核验，版本：1.10.15", result.stdout)

    def test_two_component_version_is_verified_without_changing_display(self):
        result = self.run_case("1.12", release="1.12", cli="1.12")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("已安装并通过核验，版本：1.12\n", result.stdout)
        self.assertNotIn("版本：1.12.0", result.stdout)
        self.assertIn("assistant-setup --json", result.stdout)

    def test_equivalent_versions_compare_with_missing_components_zero(self):
        for installed, release, cli in (("1.12.0", "1.12", "1.12"), ("1.12", "1.12.0", "1.12.0")):
            with self.subTest(installed=installed, release=release, cli=cli):
                result = self.run_case(installed, release=release, cli=cli)
                self.assertEqual(result.returncode, 0, result.stdout)
                self.assertIn("已安装这个版本：", result.stdout)
                self.assertIn(f"已安装并通过核验，版本：{installed}", result.stdout)

    def test_short_newer_version_is_kept_when_public_release_is_older(self):
        result = self.run_case("1.12", release="1.11.18", cli="1.12")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("已保留本机版本：1.12", result.stdout)

    def test_upgrade_from_three_components_to_two_is_selected(self):
        result = self.run_case("1.11.18", release="1.12", cli="1.11.18")
        self.assertEqual(result.returncode, 9, result.stdout)
        self.assertIn("TEST: a download was attempted", result.stdout)
        self.assertNotIn("已安装并通过核验", result.stdout)

    def test_revision_component_is_not_discarded(self):
        result = self.run_case("1.12.0.1", release="1.12", cli="1.12.0.1")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("已保留本机版本：1.12.0.1", result.stdout)
        wrong_cli = self.run_case("1.12.0.1", release="1.12", cli="1.12")
        self.assertEqual(wrong_cli.returncode, 9, wrong_cli.stdout)
        self.assertIn("安装尚未通过核验", wrong_cli.stdout)
        self.assertNotIn("已安装并通过核验", wrong_cli.stdout)

    def test_invalid_release_version_is_not_treated_as_installed(self):
        for release in ("1", "1.12.bad", "1.12.0.0.1", "1.12-beta"):
            with self.subTest(release=release):
                result = self.run_case("1.12", release=release, cli="1.12")
                self.assertEqual(result.returncode, 9, result.stdout)
                self.assertIn("安装尚未通过核验", result.stdout)
                self.assertNotIn("TEST: a download was attempted", result.stdout)

    def test_missing_or_wrong_cli_never_reports_success(self):
        for cli in (None, "1.10.13"):
            with self.subTest(cli=cli):
                result = self.run_case("1.10.14", cli=cli)
                self.assertEqual(result.returncode, 9, result.stdout)
                self.assertIn("安装尚未通过核验", result.stdout)
                self.assertNotIn("已安装并通过核验", result.stdout)

    def test_old_release_reports_unsupported_setup(self):
        result = self.run_case("1.10.13", release="1.10.13", cli="1.10.13")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("尚不支持 assistant-setup", result.stdout)


class Pan123RcloneFallbackTests(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt", "Windows packaging helper")
    def test_release_script_falls_back_to_rclone_123pan_credentials(self):
        root = Path(__file__).resolve().parent
        release_script = (root / "packaging" / "release-local.ps1").read_text(encoding="utf-8")
        self.assertIn("pan123-credentials.ps1", release_script)
        self.assertIn("Import-Pan123RcloneCredentials", release_script)
        helper = root / "packaging" / "pan123-credentials.ps1"
        with tempfile.TemporaryDirectory() as tmp:
            config = Path(tmp) / "rclone.conf"
            config.write_text(
                "[gdrive]\ntype = drive\n\n"
                "[123pan]\ntype = webdav\nurl = https://webdav.123pan.cn/webdav\n"
                "user = 13800000000\npass = plain-app-password\n",
                encoding="utf-8",
            )
            command = (
                "$ErrorActionPreference = 'Stop'\n"
                f". '{helper}'\n"
                "Remove-Item Env:PAN123_WEBDAV_USER, Env:PAN123_WEBDAV_PASS, Env:PAN123_WEBDAV_URL -ErrorAction SilentlyContinue\n"
                f"$ok = Import-Pan123RcloneCredentials -ConfigPath '{config}' -RcloneExe 'C:\\nonexistent\\rclone.exe'\n"
                "if (-not $ok) { exit 3 }\n"
                "if ($env:PAN123_WEBDAV_USER -ne '13800000000') { exit 4 }\n"
                "if ($env:PAN123_WEBDAV_PASS -ne 'plain-app-password') { exit 5 }\n"
                "if ($env:PAN123_WEBDAV_URL -ne 'https://webdav.123pan.cn/webdav') { exit 6 }\n"
                "Write-Output 'ok'\n"
            )
            encoded = base64.b64encode(command.encode("utf-16le")).decode("ascii")
            result = subprocess.run(
                ["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                encoding="utf-8",
                errors="replace",
                timeout=45,
            )
            self.assertEqual(result.returncode, 0, result.stdout)
            self.assertIn("ok", result.stdout)
