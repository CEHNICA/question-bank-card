"""命令行注册表底座：统一管理子命令解析器、执行函数与输出格式化函数。"""

from __future__ import annotations

import argparse
from collections.abc import Callable
from typing import Any

WORKFLOW = """\
处理一份试卷的标准步骤（详见 skills/tiyouju/SKILL.md）：
  1. tiyouju status                         看软件开没开、密钥填没填（缺什么、去哪免费申请）
  2. 常规 ≤8 页且当前助手能看图：tiyouju upload 卷子.pdf --parse-mode manual（或 --parse-mode mineru --scan-only --wait）→ pages --grid → cut --snap-blocks（省软件 API 额度）
     大卷（>8 页）/ 纯文本客户端 / 软件后台跑：tiyouju fast-intake 卷子.pdf --allow-cloud --json（需明确云授权）
  3. tiyouju cards latest --filter todo     列出需要逐题核对的题
  4. tiyouju show latest 9                  看第 9 题：文字 + 原卷截图（打开图片逐字对照）
  5. tiyouju fix latest 9 --stem-file 9.txt 不对就改；配图用 figures
  6. tiyouju approve latest 9               对了就打勾（记为 AI 通过）
  7. tiyouju approve latest --green         绿卡抽查后一起通过
  8. tiyouju publish latest                 入库
标签/参考答案由当前助手自己完成（不需要豆包API）：按用户需求 features --enable，再 enrich prepare / submit 写回附加内容，仍待核对。
批量的活先 claim 领一批（每道活带到期时间，助手没了活会自己回到池子里），干不完用 release 交回。
已经入库的题可直接用 edit-library 改题面/选项/配图/答案解析并直接生成新版本生效（如实记录 AI 来源）；也可选用 propose 交提案后用 workbench --accept/--reject 自己处理并发布生效。
撤回/回收站/恢复/永久删除用 withdraw / library-trash / restore / purge --confirm；永久删除不可恢复，确认目标后再执行。
whereami 告诉你老师此刻在哪、你刚提的有没有被否决。
界面调试用 `tiyouju ui` 看当前屏幕的文字快照（只读，不替代题库操作）；`tiyouju ui history` 看最近操作与报错。现行 Eagle 界面没有独立「助手工作台」入口，提案在助手对话里用 workbench 处理。
没有看图读题的密钥：征得使用者同意后 tiyouju config --reader assistant，题卡先用 MinerU 的文字，由你逐题核对。
每个命令加 --json 输出 JSON（纯 ASCII，中文写成 \\uXXXX，任何终端都不会乱码）。
退出码：0 成功，1 出错，2 题有据没打开，3 需要使用者处理。"""


class CommandRegistry:
    """将 argparse 子命令与 COMMANDS / SHOWERS 绑定为单一真相来源。"""

    def __init__(
        self,
        parser: argparse.ArgumentParser,
        subparsers: argparse._SubParsersAction[argparse.ArgumentParser],
        common: argparse.ArgumentParser,
    ) -> None:
        self.parser = parser
        self.sub = subparsers
        self.common = common
        self.commands: dict[str, Callable[..., Any]] = {}
        self.showers: dict[str, Callable[..., str]] = {}

    def add(
        self,
        name: str,
        handler: Callable[..., Any] | None = None,
        shower: Callable[..., str] | None = None,
        *,
        aliases: tuple[str, ...] | list[str] = (),
        help: str = "",
        use_common: bool = True,
    ) -> argparse.ArgumentParser:
        kwargs: dict[str, Any] = {"help": help}
        if aliases:
            kwargs["aliases"] = list(aliases)
        if use_common:
            kwargs["parents"] = [self.common]
        subparser = self.sub.add_parser(name, **kwargs)
        for key in (name, *aliases):
            if handler is not None:
                self.commands[key] = handler
            if shower is not None:
                self.showers[key] = shower
        return subparser
