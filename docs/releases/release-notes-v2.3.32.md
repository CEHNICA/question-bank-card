# 题有据 2.3.32（未签名版）

**新增 OpenCode Go：一个 Key 用 DeepSeek、MiniMax、Qwen 等多家看图模型。**

- 「设置 → API 配置 → 切题与读题」里可以选 OpenCode Go。默认模型是 DeepSeek V4.1 Flash 1017（`deepseek-v4.1-flash`），也可以换成 MiniMax-M3、Qwen3.8 Flash、GLM-5.3-Flash、Gemini 4 Argon 等。
- 接口走 OpenAI 兼容的 `https://opencode.ai/inference/go/openai/v1`。读题时关掉思考过程（`reasoning_effort: none`），网关不认这个字段会自动去掉再试一次。
- 「标签与答案」也能用同一份密钥，不用另配；也可以直接复用读题侧已经保存的 OpenCode Go 密钥。
- 模型列表里带 `-free` 的几个（MiniMax M3.1 Flash Free、Step 5 Preview Free、LongCat 2.5 Free）会标成免费模型。

本版 Windows 安装包未签名。发布附带便携版、技能包、对应源码和 SHA-256 校验清单。
