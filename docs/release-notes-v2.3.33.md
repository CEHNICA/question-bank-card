# 题有据 2.3.33（未签名版）

**OpenCode Go 能用了；「API 配置」底栏不再挂着多余的「保存更改」。**

- 修 OpenCode Go 报 `HTTP 400：Request is missing x-opencode-session` 的问题：这个网关要求客户端自报身份并带稳定会话号，现在读题、框选识读、连接测试、标签与答案四条路都会带上 `x-opencode-session` 和 `TiYouJu/2.3.33` 的 User-Agent。其他服务商不受影响。
- 「API 配置」底部：配置已经保存、没有未保存的改动时，只留一行「API 配置已保存…」，不再同时摆一个「保存更改」和「放弃更改」。有改动时才出现这两个按钮。

本版 Windows 安装包未签名。发布附带便携版、技能包、对应源码和 SHA-256 校验清单。
