"""发布签名门禁：只使用虚构凭据、文件和证书，不运行安装包。"""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PWSH = shutil.which("pwsh")


def ps_literal(value: Path | str) -> str:
    return "'" + str(value).replace("'", "''") + "'"


@unittest.skipUnless(PWSH, "需要 PowerShell 7")
class ReleaseSigningTests(unittest.TestCase):
    def run_ps(self, command: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess:
        return subprocess.run(
            [PWSH, "-NoProfile", "-NonInteractive", "-Command", command],
            capture_output=True,
            text=True,
            encoding="utf-8",
            env=env,
            timeout=20,
        )

    def preflight(self, values: dict[str, str]) -> tuple[subprocess.CompletedProcess, str]:
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "output.txt"
            env = os.environ.copy()
            for name in (
                "SIGNPATH_API_TOKEN",
                "SIGNPATH_ORG_ID",
                "SIGNPATH_PROJECT_SEC",
                "SIGNPATH_PROJECT_VAR",
                "SIGNPATH_POLICY_SEC",
                "SIGNPATH_POLICY_VAR",
            ):
                env.pop(name, None)
            env.update(values)
            env["GITHUB_OUTPUT"] = str(output)
            result = self.run_ps("& " + ps_literal(ROOT / "packaging/check_release_signing.ps1"), env)
            return result, output.read_text(encoding="utf-8-sig") if output.exists() else ""

    def test_missing_or_blank_credentials_switch_to_unsigned_release(self):
        # 没有签名凭证不再让整条流水线变红：明确切到未签名通道，并把缺哪几个说清楚。
        for values in (
            {},
            {"SIGNPATH_API_TOKEN": "fake-token"},
            {"SIGNPATH_ORG_ID": "fake-org"},
            {"SIGNPATH_API_TOKEN": " ", "SIGNPATH_ORG_ID": "fake-org"},
        ):
            with self.subTest(values=values):
                result, output = self.preflight(values)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("enabled=false", output)
                self.assertIn("SIGNPATH_", result.stdout + result.stderr)
                self.assertNotIn("project_slug=question-bank-card", output)

    def test_complete_config_passes_without_printing_credentials(self):
        result, output = self.preflight({"SIGNPATH_API_TOKEN": "fake-private-token", "SIGNPATH_ORG_ID": "fake-org"})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("enabled=true", output)
        self.assertIn("project_slug=question-bank-card", output)
        self.assertIn("policy_slug=release-signing", output)
        self.assertNotIn("fake-private-token", result.stdout + result.stderr + output)

    def test_custom_config_and_invalid_output_injection(self):
        values = {
            "SIGNPATH_API_TOKEN": "fake-token",
            "SIGNPATH_ORG_ID": "fake-org",
            "SIGNPATH_PROJECT_VAR": "my-project",
            "SIGNPATH_POLICY_SEC": "approved-policy",
        }
        result, output = self.preflight(values)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("project_slug=my-project", output)
        self.assertIn("policy_slug=approved-policy", output)
        values["SIGNPATH_PROJECT_VAR"] = "bad\npolicy_slug=wrong"
        result, output = self.preflight(values)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(output, "")

    def verify(self, signature_body: str, *, missing_installer: bool = False) -> subprocess.CompletedProcess:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for name in ("QuestionBankCard.exe", "tiyouju.exe", "setup.exe"):
                if name != "setup.exe" or not missing_installer:
                    (root / name).write_bytes(b"MZ-test-only")
            command = (
                "$ErrorActionPreference = 'Stop'; function Get-AuthenticodeSignature { param($LiteralPath) "
                + signature_body
                + " }; & "
                + ps_literal(ROOT / "packaging/verify_release_signatures.ps1")
                + " -BundleRoot "
                + ps_literal(root)
                + " -InstallerPath "
                + ps_literal(root / "setup.exe")
            )
            return self.run_ps(command)

    def test_all_three_trusted_timestamped_files_pass(self):
        result = self.verify(
            "[pscustomobject]@{Status='Valid'; SignerCertificate=@{Thumbprint='same'}; TimeStamperCertificate=@{Subject='TSA'}}"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.count(".exe"), 3)

    def test_unsigned_or_invalid_signature_stops_release(self):
        for status in ("NotSigned", "HashMismatch", "NotTrusted", "UnknownError"):
            with self.subTest(status=status):
                result = self.verify(
                    f"[pscustomobject]@{{Status='{status}'; SignerCertificate=$null; TimeStamperCertificate=$null}}"
                )
                self.assertNotEqual(result.returncode, 0)

    def test_missing_timestamp_stops_release(self):
        result = self.verify(
            "[pscustomobject]@{Status='Valid'; SignerCertificate=@{Thumbprint='same'}; TimeStamperCertificate=$null}"
        )
        self.assertNotEqual(result.returncode, 0)

    def test_different_installer_publisher_stops_release(self):
        result = self.verify(
            "$key = if ($LiteralPath.EndsWith('setup.exe')) {'other'} else {'same'}; [pscustomobject]@{Status='Valid'; SignerCertificate=@{Thumbprint=$key}; TimeStamperCertificate=@{Subject='TSA'}}"
        )
        self.assertNotEqual(result.returncode, 0)

    def test_missing_installer_stops_release(self):
        result = self.verify(
            "[pscustomobject]@{Status='Valid'; SignerCertificate=@{Thumbprint='same'}; TimeStamperCertificate=@{Subject='TSA'}}",
            missing_installer=True,
        )
        self.assertNotEqual(result.returncode, 0)

    def publish_fixture(self, scenario: str, *, draft: bool = False) -> tuple[subprocess.CompletedProcess, list[str]]:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            assets = root / "assets"
            assets.mkdir()
            for name in ("TiYouJu-Setup-2.3.37.exe", "SHA256SUMS.txt", "source.zip"):
                (assets / name).write_bytes(f"fixture {name}".encode())
            asset_info = r"""
$fixtureAssets = @(Get-ChildItem -LiteralPath $env:QB_TEST_RELEASE_DIR -File | ForEach-Object {
    @{
        name = $_.Name
        size = $_.Length
        state = 'uploaded'
        digest = 'sha256:' + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    }
})
$scenario = $env:QB_TEST_RELEASE_SCENARIO
$global:LASTEXITCODE = 0
function gh {
    $global:LASTEXITCODE = 0
    $command = $args -join ' '
    Add-Content -LiteralPath $env:QB_TEST_RELEASE_CALLS -Value $command
    if ($args[0] -eq 'api') {
        if ($command -match '/git/ref/') {
            switch ($scenario) {
                'missing-tag' { $global:LASTEXITCODE = 1; return }
                'wrong-tag' { '{"object":{"type":"commit","sha":"different"}}'; return }
                'annotated' { '{"object":{"type":"tag","sha":"tag-object"}}'; return }
            }
        }
        '{"object":{"type":"commit","sha":"expected"}}'
        return
    }
    if ($args[1] -eq 'view') {
        if ($args -contains 'isDraft,assets') {
            if ($scenario -eq 'bad-digest') { $fixtureAssets[0].digest = 'sha256:wrong' }
            if ($scenario -eq 'missing-asset') { $fixtureAssets = @($fixtureAssets | Select-Object -Skip 1) }
            @{isDraft=$true;assets=$fixtureAssets} | ConvertTo-Json -Depth 4 -Compress
        } elseif ($scenario -eq 'published') {
            '{"isDraft":false}'
        } elseif ($scenario -eq 'resume') {
            '{"isDraft":true}'
        } else {
            $global:LASTEXITCODE = 1
        }
        return
    }
    if ($args[1] -eq 'upload' -and $scenario -eq 'upload-failed') { $global:LASTEXITCODE = 1 }
}
"""
            command = (
                "$ErrorActionPreference = 'Stop'; "
                + asset_info
                + "\n. "
                + ps_literal(ROOT / "packaging/release-github.ps1")
                + "\nPublish-GitHubRelease -Repository 'fixtures/sample' -Version '2.3.37' -Commit 'expected'"
                + " -Title 'Fixture' -NotesFile 'notes.md' -AssetDirectory "
                + ps_literal(assets)
                + (" -Draft" if draft else "")
            )
            calls = root / "calls.txt"
            result = self.run_ps(
                command,
                {
                    **os.environ,
                    "QB_TEST_RELEASE_DIR": str(assets),
                    "QB_TEST_RELEASE_SCENARIO": scenario,
                    "QB_TEST_RELEASE_CALLS": str(calls),
                },
            )
            return result, calls.read_text(encoding="utf-8").splitlines() if calls.exists() else []

    def test_release_stays_private_until_every_draft_asset_matches(self):
        for scenario in ("upload-failed", "bad-digest", "missing-asset"):
            with self.subTest(scenario=scenario):
                result, calls = self.publish_fixture(scenario)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertTrue(
                    any("release create" in call and "--draft --verify-tag" in call for call in calls), calls
                )
                self.assertFalse(any("--draft=false" in call for call in calls), calls)
                self.assertEqual(any("isDraft,assets" in call for call in calls), scenario != "upload-failed", calls)

    def test_matching_annotated_tag_or_existing_draft_can_publish(self):
        for scenario in ("annotated", "resume"):
            with self.subTest(scenario=scenario):
                result, calls = self.publish_fixture(scenario)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("--draft=false", calls[-1])
                verified = next(i for i, call in enumerate(calls) if "isDraft,assets" in call)
                self.assertTrue(any("git/ref/tags/" in call for call in calls[verified + 1 : -1]), calls)
                self.assertLess(next(i for i, call in enumerate(calls) if "release upload" in call), verified)
                if scenario == "annotated":
                    self.assertTrue(any("/git/tags/tag-object" in call for call in calls), calls)
                else:
                    self.assertFalse(any("release create" in call for call in calls), calls)

    def test_invalid_remote_tag_and_existing_public_release_stop_before_upload(self):
        for scenario in ("missing-tag", "wrong-tag", "published"):
            with self.subTest(scenario=scenario):
                result, calls = self.publish_fixture(scenario)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertFalse(
                    any(
                        "release create" in call or "release edit" in call or "release upload" in call for call in calls
                    ),
                    calls,
                )

    def test_explicit_draft_mode_verifies_assets_without_publishing(self):
        result, calls = self.publish_fixture("annotated", draft=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("isDraft,assets", calls[-1])
        self.assertFalse(any("--draft=false" in call for call in calls), calls)


class ReleaseWorkflowTests(unittest.TestCase):
    def test_signing_steps_are_gated_on_configured_credentials(self):
        workflow = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")
        # 检查配置要在打包之前，签名校验要在组装附件之前。
        self.assertLess(
            workflow.index("./packaging/check_release_signing.ps1"), workflow.index("name: Build the installer")
        )
        self.assertLess(
            workflow.index("./packaging/verify_release_signatures.ps1"),
            workflow.index("name: Assemble the public assets"),
        )
        # 先把安装包同步到 123 云盘直链再公开 GitHub Release，避免发版空窗期回落慢速 R2。
        self.assertLess(
            workflow.index("name: Assemble the public assets"),
            workflow.index("name: Sync release binaries to 123pan direct-link space"),
        )
        self.assertLess(
            workflow.index("name: Sync release binaries to 123pan direct-link space"),
            workflow.index("name: Upload and verify the release before publishing"),
        )
        # 八个签名相关步骤都按 enabled 门控：没有凭证时跳过，不留下失败的运行记录。
        self.assertEqual(workflow.count("if: steps.signpath.outputs.enabled == 'true'"), 8)
        # 未签名包必须在标题上写明，不许冒充已签名发行版。
        self.assertIn("（未签名版）", workflow)
        self.assertIn("test_release_signing", workflow)
        self.assertIn("test_release_signing", (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
