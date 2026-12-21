"""Windows packaged UI regression check with a local plugin and synthetic records.

Run with python tools/check_assistant_release.py --plugin path/to/file.tugplugin
after building the bundle. Requires requests and Playwright Chromium. No live model calls.
"""

import argparse
import json
import socket
import subprocess as sp
import tempfile
import time
from pathlib import Path

import requests
from check_practice_browser import private_environment

root = Path(__file__).resolve().parents[1]
qa = root / "tmp/assistant-smoke"


def port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait(client, url):
    for _ in range(120):
        try:
            r = client.get(url, timeout=1)
            if r.ok:
                return r.json()
        except requests.RequestException:
            pass
        time.sleep(0.25)
    raise ValueError("no server")


def run(bundle, plugin):
    qa.mkdir(parents=True, exist_ok=True)
    client = requests.Session()
    client.trust_env = False
    client.headers["X-QB-Request"] = "1"
    with tempfile.TemporaryDirectory(dir=qa) as tmp:
        d = Path(tmp)
        user = d / "test"
        data = user / "data"
        (data / "plugins").mkdir(parents=True)
        (data / "plugins" / "state.json").write_text(
            json.dumps({"enabled": {"tiyouju-companion": True, "whiteboard": True}})
        )
        app = bundle / "QuestionBankCard.exe"
        cli = bundle / "tiyouju.exe"
        url = "http://127.0.0.1:" + str(port())
        env = private_environment(user, url)
        env.update(QB_FRONTEND_ROOT=str(bundle / "_internal/frontend"), QB_PLUGINS_ROOT=str(user / "plugins"))

        def start(*args):
            with (qa / "server.log").open("a") as log:
                return sp.Popen(
                    [app, "--internal-role", *args],
                    cwd=d,
                    env=env,
                    creationflags=sp.CREATE_NO_WINDOW,
                    stdout=sp.DEVNULL,
                    stderr=log,
                )

        assert start("migrate", "--noinput").wait(timeout=90) == 0
        server = start("runserver", url.split("//")[1], "--noreload")
        api = url + "/api/plugins/tiyouju-companion/"

        def install(file):
            path = file
            resp = client.post(
                api + "install-archive",
                files={"archive": ("tiyouju-companion.tugplugin", path.read_bytes(), "application/zip")},
                timeout=65,
            )
            print("install", file, resp.status_code, resp.json().get("version"), resp.json().get("error"))
            assert resp.ok

        def toggle(enabled):
            result = client.post(api + "toggle", json={"enabled": enabled}, timeout=30)
            assert result.ok, (result.status_code, result.content[:120])

        try:
            print("isolated desktop", wait(client, url + "/api/health"))
            install(plugin)
            toggle(True)
            board = client.post(url + "/api/whiteboards", json={"title": "QA"}, timeout=10).json()["board"]
            print("capabilities", client.get(url + "/api/assistant/capabilities").json())
            for cmd in [["lan-status"], ["capabilities", "--query", "局域网"]]:
                out = json.loads(sp.check_output([cli, *cmd, "--json"], env=env))
                print(cmd, out.get("settings") or out["runtime"]["state"])
            for profile in ["core", "full"]:
                msgs = [
                    {"jsonrpc": "2.0", "id": i, "method": method, "params": params}
                    for i, (method, params) in enumerate(
                        [
                            ("initialize", {}),
                            ("tools/list", {}),
                            ("tools/call", {"name": "capabilities", "arguments": {}}),
                            ("tools/call", {"name": "skill_guide", "arguments": {"topic": "start"}}),
                            ("tools/call", {"name": "lan_status", "arguments": {}}),
                        ]
                    )
                ]
                output = sp.check_output(
                    [cli, "mcp", "--profile", profile],
                    input=("\n".join(json.dumps(m) for m in msgs) + "\n").encode(),
                    env=env,
                    timeout=30,
                )
                responses = [json.loads(line)["result"] for line in output.splitlines()]
                assert all(not r.get("isError") for r in responses)
                info = json.loads(responses[2]["content"][0]["text"])
                assert info["tools"] == [r["name"] for r in responses[1]["tools"]] and info["profile"] == profile
                assert "capabilities" in responses[3]["content"][0]["text"]
                assert (
                    "pairing" not in responses[4]["content"][0]["text"]
                    and "/settings#lan" in responses[4]["content"][0]["text"]
                )
                print("MCP", profile, len(info["tools"]), info["command_count"], len(info["skill_topics"]))
            from playwright.sync_api import sync_playwright

            with sync_playwright() as pw:
                browser = pw.chromium.launch()
                p = browser.new_page(viewport={"width": 1380, "height": 850})
                p.set_default_timeout(7000)
                errors = []
                p.on("pageerror", lambda e: errors.append(str(e)))
                calls = []

                def route(r):
                    if r.request.url.startswith(url + "/"):
                        return r.continue_()
                    if r.request.url.startswith("http://127.0.0.1:18768/"):
                        headers = {
                            "Access-Control-Allow-Origin": url,
                            "Access-Control-Allow-Headers": "Content-Type,X-TYJ-Client",
                        }
                        if r.request.method == "OPTIONS":
                            return r.fulfill(status=204, headers=headers)
                        if r.request.url.endswith("lesson"):
                            calls.append(r.request.post_data_json["action"])
                            if len(calls) == 1:
                                return r.fulfill(status=503, headers=headers, json={"error": "测试连接失败"})
                        return r.fulfill(
                            headers=headers,
                            json={"app": "tiyouju-whiteboard-v1", "installed": True, "answer": "测试回答已保存"},
                        )
                    r.abort()

                p.route("**/*", route)
                try:
                    p.goto(url + "/eagle", wait_until="domcontentloaded")
                    p.locator('[aria-label="偏好设置"]').first.click()
                    p.locator("[data-pref-tab=lan]").click()
                    p.locator("#lanAccessToggle:enabled").wait_for(state="attached")
                    print("LAN", p.locator("#lanAccessState").inner_text())
                    assert not p.locator("#lanAccessRetry").is_visible()
                    p.screenshot(path=qa / "lan.png")
                    p.goto(url + "/whiteboard?board=" + board["id"], wait_until="domcontentloaded")
                    p.evaluate(
                        """async board => {const req=indexedDB.open('tiyouju-study-journal',1); await new Promise((ok,bad)=>{req.onupgradeneeded=()=>req.result.createObjectStore('events',{autoIncrement:true}).createIndex('topic','topic');req.onsuccess=ok;req.onerror=bad});const tx=req.result.transaction('events','readwrite');tx.objectStore('events').add({topic:'board:'+board,board,role:'我的想法',at:'2025-01-01T12:00:00Z',text:'旧版原话0123',image:'data:image/png;base64,TEST'});await new Promise((ok,bad)=>{tx.oncomplete=ok;tx.onabort=bad});req.result.close()}""",
                        board["id"],
                    )
                    p.locator("#wbToolsToggleBtn").click()
                    p.locator("#wbTutorOptions").click()
                    p.locator("#wbTutorRoute").select_option("codex")
                    p.locator("#wbTutorDialog button[value=close]").click()
                    p.locator("#wbToolsToggleBtn").click()
                    p.locator("#wbExplain").click()
                    p.locator("#wbRetry").wait_for()
                    assert calls == ["explain"]
                    print("retry", p.locator("#wbRetryText").inner_text(), calls)
                    p.locator("#wbRetry").click()
                    p.get_by_text("测试回答已保存", exact=False).first.wait_for()
                    print("answer", calls)
                    p.locator("#wbArchiveBtn").click()
                    p.locator("#wbLegacyBtn").click()
                    p.get_by_text("旧版原话0123", exact=False).first.wait_for()
                    print("local", p.locator("#wbLegacyList").inner_text())
                    p.locator("#wbLegacyImport").click()
                    p.wait_for_function("document.querySelector('#wbLegacyStatus').textContent.includes('已导入')")
                    print("copy", p.locator("#wbLegacyStatus").inner_text())
                    assert "已导入 1 条，已存在 1 条，失败 0 条" in p.locator("#wbLegacyStatus").inner_text()
                    with p.expect_download() as dl:
                        p.locator("#wbLegacyBackup").click()
                    assert "data:image/png;base64,TEST" in Path(dl.value.path()).read_text(encoding="utf8")
                    p.locator("#wbLegacyClose").click()
                    p.reload(wait_until="domcontentloaded")
                    p.get_by_text("测试回答已保存", exact=False).first.wait_for()
                    print("restored", calls)
                    p.screenshot(path=qa / "whiteboard.png")
                    second = client.post(url + "/api/whiteboards", json={"title": "QA-B"}, timeout=10).json()["board"]
                    p.goto(url + "/whiteboard?board=" + second["id"], wait_until="domcontentloaded")
                    p.locator("#wbToolsToggleBtn").wait_for()
                    assert p.get_by_text("测试回答已保存", exact=False).count() == 0
                    assert calls == ["explain", "explain"] and not errors, errors
                    print("PASS page isolation, CLI, MCP, archive, retry")
                finally:
                    p.screenshot(path=qa / "last.png")
                    browser.close()
        finally:
            try:
                toggle(False)
            except Exception:
                pass
            server.terminate()
            server.wait(timeout=12)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, default=root / "packaging/dist/QuestionBankCard")
    parser.add_argument("--plugin", type=Path, required=True)
    args = parser.parse_args()
    run(args.bundle.resolve(), args.plugin.resolve())
