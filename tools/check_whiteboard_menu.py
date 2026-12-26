"""白板教具菜单浏览器回归。安装开发依赖后运行 python tools/check_whiteboard_menu.py。"""

import sys
import unittest
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import Route, expect, sync_playwright

FRONTEND = Path(__file__).resolve().parents[1] / "frontend"
ORIGIN = "https://whiteboard.test"
BOARD_ID = "00000000-0000-4000-8000-000000000001"
VIEWPORTS = [(1440, 900), (1180, 720), (961, 640), (960, 640), (800, 600)]


def serve_whiteboard(route: Route):
    """仅加载仓库内前端资源和虚构的空白画板，不访问本机服务。"""
    url = urlsplit(route.request.url)
    if url.hostname != "whiteboard.test":
        return route.abort()
    if url.path == f"/api/whiteboards/{BOARD_ID}":
        return route.fulfill(json={"ok": True, "board": {"id": BOARD_ID, "paper_style": "blank"}})
    if url.path == "/api/whiteboards/companion/status":
        return route.fulfill(json={"ok": True, "engine_installed": False})
    if url.path.startswith("/api/"):
        return route.fulfill(json={"ok": True, "plugins": {}, "boards": []})

    name = url.path.removeprefix("/static/").lstrip("/")
    if name == "whiteboard":
        name = "whiteboard/index.html"
    elif name.startswith("whiteboard"):
        name = f"whiteboard/{name}"
    asset = (FRONTEND / name).resolve()
    if asset.is_relative_to(FRONTEND) and asset.is_file():
        return route.fulfill(path=asset)
    return route.fulfill(status=404)


class WhiteboardMenuTest(unittest.TestCase):
    def setUp(self):
        playwright = self.enterContext(sync_playwright())
        # Windows CI 已有 Edge，其他平台用 playwright install chromium。
        self.browser = playwright.chromium.launch(channel="msedge" if sys.platform == "win32" else None)
        self.addCleanup(self.browser.close)

    def open_board(self, width, height):
        page = self.browser.new_page(viewport={"width": width, "height": height})
        self.addCleanup(page.close)
        page.route("**/*", serve_whiteboard)
        page.on("filechooser", lambda chooser: chooser.set_files([]))
        page.goto(f"{ORIGIN}/whiteboard?board={BOARD_ID}")
        expect(page.locator("#wbSaveBadge")).to_have_attribute("aria-label", "已就绪")
        return page

    def check_open_menu(self, page):
        menu = page.locator("#wbAidsPopover")
        expect(page.locator("#wbAidsMenuBtn")).to_have_attribute("aria-expanded", "true")
        expect(menu).to_be_visible()
        # 等弹层和箭头入场结束，再检查位置，避免点击时自动滚动掩盖越界。
        page.locator("#wbAidsMenuWrap").evaluate(
            "el => Promise.all(el.getAnimations({subtree: true}).map(a => a.finished))"
        )
        expect(menu).to_be_in_viewport(ratio=1)
        rect = menu.bounding_box()
        dock = page.locator("#wbToolDock").bounding_box()
        # 箭头原图向下，旋转 180° 时矩阵的第一项从 1 变为 -1。
        arrow = page.locator(".wb-aids-chevron").evaluate("el => new DOMMatrix(getComputedStyle(el).transform).a")
        if page.viewport_size["width"] <= 960:
            self.assertLessEqual(rect["y"] + rect["height"], dock["y"])
            self.assertGreater(arrow, 0)
        else:
            self.assertGreaterEqual(rect["y"], dock["y"] + dock["height"])
            self.assertLess(arrow, 0)

    def test_menu_items(self):
        for width, height in VIEWPORTS:
            with self.subTest(width=width, height=height):
                page = self.open_board(width, height)
                toggle = page.locator("#wbAidsMenuBtn")
                menu = page.locator("#wbAidsPopover")
                items = menu.locator("button")
                expect(items).to_have_count(6)
                for item in items.all():
                    toggle.click(timeout=3000)
                    self.check_open_menu(page)
                    expect(item).to_be_in_viewport(ratio=1)
                    item.click(timeout=3000)
                    expect(menu).to_be_hidden()
                    expect(toggle).to_have_attribute("aria-expanded", "false")

    def test_resize_with_open_menu(self):
        page = self.open_board(961, 640)
        page.locator("#wbAidsMenuBtn").click()
        for width in (961, 960, 961):
            page.set_viewport_size({"width": width, "height": 640})
            self.check_open_menu(page)
        page.locator("#wbCyclePenBtn").click(timeout=3000)
        expect(page.locator("#wbAidsPopover")).to_be_hidden()


if __name__ == "__main__":
    unittest.main()
