"""Verify the packaged mobile workspace on a trusted LAN with disposable data.
Use on Windows with Playwright Chromium installed. Starts temporary listeners
on the LAN interfaces selected by the app. No live model requests.
"""

import argparse
import subprocess as sp
import tempfile
from pathlib import Path

import requests
from check_assistant_release import port, private_environment, root, wait
from playwright.sync_api import sync_playwright


def run(ip, plugin, python):
    bundle = root / "packaging/dist/QuestionBankCard"
    app = bundle / "QuestionBankCard.exe"
    qa = root / "tmp/mobile-check"
    qa.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=qa) as tmp:
        d = Path(tmp)
        user = d / "user"
        (user / "data").mkdir(parents=True)

        n = port()
        url = f"http://127.0.0.1:{n}"
        env = private_environment(user, url)
        env.update(
            QB_FRONTEND_ROOT=str(bundle / "_internal/frontend"),
            QB_PLUGINS_ROOT=str(user / "plugins"),
            QB_LAN_DYNAMIC="1",
            QB_SERVER_PORT=str(n),
        )

        def start(*args):
            return sp.Popen(
                [app, "--internal-role", *args],
                cwd=d,
                env=env,
                creationflags=sp.CREATE_NO_WINDOW,
                stdout=sp.DEVNULL,
                stderr=sp.DEVNULL,
            )

        assert start("migrate", "--noinput").wait(timeout=90) == 0
        seed = """import django,sys;django.setup()
from core.models import PublishedQuestion, Paper
from core import library_folders
book = Paper.objects.create(filename="数学教材.pdf",kind="pdf",material_type=Paper.MaterialType.BOOK,sha256="a"*64,status="ready")
qids=[]
for i in range(1,21):
 text='圆锥曲线' if i==1 else '函数与方程'
 stem=text+'：已知 $f(x)=x^2+2x+1$，求 $f('+str(i)+')$ 的值。'
 pub=PublishedQuestion.objects.create(paper=book,number=i,version=1,source_filename='高中数学练习题选编与模拟考试真题汇编.pdf',question_type="single",content_hash=str(i),search_text=stem,content={'section':'第一章 · 函数' if i<8 else '第二章 · 方程','stem':stem,'options':{'A':'$x^2$','B':'$-1$','C':'$2$','D':'$3$'}})
 qids.append(str(pub.id))
state=library_folders._empty_state()
state["user_folders"]=[{"name":"数学","id":"qa","questionIds":[]},{"id":"qa-1","name":"错题","parentId":"qa","questionIds":qids[:2]}]
library_folders._save_unlocked(state)
"""
        sp.run([python, "-c", seed], cwd=root / "backend", env=env, check=True)

        s = start("runserver", url.split("//")[1], "--noreload")
        c = requests.Session()
        c.trust_env = False
        c.headers["X-QB-Request"] = "1"
        try:
            wait(c, url + "/api/health")
            assert not c.get(url + "/api/lan/settings", timeout=8).json()["enabled"]
            with sync_playwright() as pw:
                b = pw.chromium.launch(args=["--no-proxy-server"])
                p = b.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
                errors = []
                p.on("pageerror", lambda e: errors.append(str(e)[:120]))
                p.set_default_timeout(6000)
                m = c.post(url + "/api/lan/enable", json={}, timeout=10).json()
                print("active", m["listening"]["active"], "interfaces", len(m["listening"]["addresses"]))
                a = next(a for a in m["addresses"] if a["ip"] == ip)
                assert a["qr"] and a["url"] == f"http://{ip}:{n}/pair"
                host = a["url"][:-5]
                assert c.get(host + "/api/lan/settings", timeout=5).status_code == 401
                result = p.goto(a["url"] + "#" + m["pairing"]["code"], wait_until="domcontentloaded")
                print("pair", result.status)
                assert result.status == 200
                p.locator("#pairSubmit:enabled").click(timeout=6000)
                p.wait_for_url("**/eagle*", timeout=10000, wait_until="domcontentloaded")
                print("Mobile workspace", p.title())
                result = p.evaluate(
                    "async () => await Promise.all(['/api/lan/device','/api/lan/settings'].map(async path => (await fetch(path)).status))"
                )
                print("device, private settings", result)
                assert result == [200, 403]
                assert len(c.get(url + "/api/lan/settings", timeout=8).json()["devices"]) == 1

                def shot(name):
                    p.wait_for_timeout(180)
                    print(name, errors, p.locator("body").inner_text()[:50])
                    p.screenshot(path=str(qa / ("mobile-" + name + ".png")))

                p.wait_for_timeout(1100)
                assert not p.locator("[data-view=tutor]").is_visible()

                endpoint = url + "/api/plugins/tiyouju-companion/"
                install = c.post(
                    endpoint + "install-archive",
                    files={"archive": (plugin.name, plugin.read_bytes(), "application/zip")},
                    timeout=65,
                )
                assert install.ok
                assert c.post(endpoint + "toggle", json={"enabled": True}, timeout=30).ok
                p.locator("#connect").click()
                assert not p.locator("[data-view=tutor]").is_visible()
                assert not p.locator(".askHere").count()
                shot("lib")
                assert p.locator("article").count() == 16
                p.locator("#more").click()
                p.wait_for_function("document.querySelectorAll('article').length===20")

                def choose():
                    p.locator("#search").fill("")
                    p.locator("#search").fill("圆锥曲线")
                    p.wait_for_function("document.querySelectorAll('article').length===1")
                    p.locator("article button.primary").first.click()

                assert not p.locator("[data-view=board]").is_visible()
                assert not p.get_by_text("写一写", exact=True).count()
                p.locator("#folder").click()
                p.locator("[aria-label='展开或收起数学']").click()
                shot("folders")
                p.get_by_text("错题", exact=False).first.click()
                p.wait_for_function("document.querySelectorAll('article').length===2")
                p.locator("#search").fill("圆锥曲线")
                p.wait_for_function("document.querySelectorAll('article').length===1")
                p.locator("#folder").click()
                p.locator("[aria-label^='展开或收起数学教材']").first.click()
                p.get_by_text("第一章", exact=False).first.click()
                p.wait_for_function("document.querySelectorAll('article').length===7")
                p.locator("#scope").click()
                p.locator("#install").click()
                shot("install")
                p.locator("#appClose").click()
                p.locator("#capture").click()
                assert "没有允许" in p.locator("#receipt").inner_text()
                p.locator("#dismissPhoto").click()
                assert c.post(url + "/api/lan/photo-access", json={"enabled": True}).ok
                with p.expect_response("**/api/lan/device"):
                    p.locator("#connect").click()

                def take_photo(expect):
                    assert p.locator("#cameraFile").get_attribute("capture") == "environment"
                    with p.expect_file_chooser() as chooser:
                        p.locator("#capture").click()
                    with p.expect_response("**/api/lan/photo", timeout=30000) as transfer:
                        chooser.value.set_files(qa / "mobile-lib.png")
                    assert transfer.value.ok, transfer.value.status
                    p.get_by_text(expect, exact=True).wait_for()
                    shot("upload" if transfer.value.status == 201 else "duplicate")
                    p.locator("#dismissPhoto").click()

                take_photo("已上传到电脑")
                p.set_viewport_size({"width": 844, "height": 390})
                p.goto(host + "/whiteboard", wait_until="domcontentloaded")
                p.locator("article").first.wait_for()
                assert not p.locator("[data-view=board]").is_visible()
                assert not p.locator("#ink").is_visible()
                assert p.url == host + "/eagle"
                shot("landscape-phone")
                p.set_viewport_size({"width": 820, "height": 1180})
                p.reload()
                p.locator("[data-view=board]").wait_for()
                p.locator("[data-view=tutor]").wait_for()
                take_photo("电脑已有这张照片，未重复录入")
                choose()
                shot("board")
                assert not p.locator("#save").is_visible()
                rect = p.locator("#ink").bounding_box()
                assert rect["height"] >= 130
                p.mouse.move(rect["x"] + 12, rect["y"] + 30)
                p.mouse.down()
                p.mouse.move(rect["x"] + 122, rect["y"] + 110, steps=10)
                p.mouse.up()
                p.locator("#undo").click()
                p.locator("#redo").click()
                p.reload()
                p.locator("article button.primary").first.wait_for()
                choose()
                assert "1 笔" in p.locator("#saved").inner_text()
                assert c.post(url + "/api/lan/whiteboard-write", json={"enabled": True}).ok
                p.locator("#connect").click()
                p.locator("#save").click()
                p.wait_for_function("document.querySelector('#notice').textContent.includes('另存')")
                boards = c.get(url + "/api/whiteboards").json()["boards"]
                assert len(boards) == 1 and boards[0]["stroke_count"] == 1 and boards[0]["has_preview"]
                print("desktop snapshot OK")
                p.locator("#pages").click()
                p.locator("#boards button").first.click()
                p.locator("#boards img").first.wait_for()
                p.locator("#close").click()
                for w, h in [(820, 1180), (1130, 730)]:
                    p.set_viewport_size({"width": w, "height": h})
                    shot(str(w))
                    assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
                p.locator("[data-view=tutor]").click()
                assert p.locator("#ask button").is_disabled()
                assert c.post(url + "/api/lan/tutor-access", json={"enabled": True}).ok
                p.locator("#connect").click()
                p.route(
                    "**/api/lan/tutor",
                    lambda route: route.fulfill(
                        json={"answer": "你已经写出了第一步。试试把 $x=1$ 代回原式，你会得到什么？"}
                    ),
                )
                p.locator("#message").fill("老师，你能看看我的第一步吗？")
                p.locator("#attach").check()
                p.locator("#ask button").click()
                p.locator(".bubble:not(.mine)").first.wait_for()
                shot("tablet-tutor")
                p.set_viewport_size({"width": 390, "height": 844})
                p.goto(host + "/eagle")
                p.locator("article").first.wait_for()
                assert not p.locator("[data-view=tutor]").is_visible()
                assert not p.locator("[data-view=board]").is_visible()
                assert not p.locator(".askHere").count()
                p.set_viewport_size({"width": 320, "height": 568})
                shot("small")
                assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
                assert not errors, errors
                b.close()
                print("PASS mobile pairing with temporary data")
        finally:
            try:
                c.post(url + "/api/plugins/tiyouju-companion/toggle", json={"enabled": False}, timeout=20)
                result = c.post(url + "/api/lan/disable", json={}, timeout=10).json()
                assert not result["listening"]["active"]
                print("disabled")
            finally:
                s.terminate()
                s.wait(timeout=15)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ip", required=True, help="This PC's trusted LAN IPv4 address")
    parser.add_argument("--plugin", required=True, type=Path)
    parser.add_argument("--python", required=True, type=Path, help="Python with backend dependencies")
    args = parser.parse_args()
    run(args.ip, args.plugin.resolve(), args.python.resolve())
