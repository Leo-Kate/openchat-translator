# OpenChat Translator for WhatsApp

一个独立的 Manifest V3 Chrome 扩展，为 WhatsApp Web 提供双向消息翻译。项目参考了 Chrome Web Store 上公开展示的交互方向，但不复制目标扩展的品牌、代码、截图或私有服务。

项目仓库：[Leo-Kate/openchat-translator](https://github.com/Leo-Kate/openchat-translator)

## 关注项目

打开仓库页面后，点击 **Watch → Custom → Releases** 只订阅版本更新，也可以选择 **All Activity**。欢迎通过 Issue 报告页面兼容性问题，请用合成样例代替真实聊天内容。

## 当前功能

- 逐条自动识别收到的消息并翻译为中文，客户交替使用俄语、西班牙语和英语也无需切换。悬停消息后点击 `T` 可手动翻译；自己已发出的消息只按需翻译
- 纯图片、视频、语音、文件、纯链接和常见钱包地址/交易哈希跳过；图片或视频有文字说明时，只翻译说明。普通句子中的链接原样保留
- 在 WhatsApp 输入框上方选择「回复语言」。能识别到对话 ID 时，选择会保存在本地，切回联系人时自动恢复；暂时识别不到时只在当前对话使用
- 点击「翻译草稿」或按 `Alt + Enter`，把译文放进输入框。再次点击可恢复原文，换一种回复语言可从原稿重新翻译。默认由你检查后发送；可在设置里启用快捷键直接发送
- 点击「暂停自动翻译」只暂停当前对话，已有译文仍可查看，消息和草稿仍可手动翻译
- 中文、英语、西班牙语、法语、德语、意大利语、葡萄牙语、日语、韩语、阿拉伯语、俄语和印尼语
- Google Translate 公开接口为默认引擎，MyMemory 免费接口自动回退
- DeepL、OpenAI、Anthropic/Claude、Gemini、豆包、通义千问和 OpenAI 兼容中转站可通过 API Key 接入
- 本地翻译缓存、颜色和字号设置
- 设置页可用“测试当前引擎”验证 API Key、模型和中转站地址
- 设置全部存储在浏览器本地

设置页为中文。收到的消息使用「我的语言」作为目标；关闭自动检测后，才把设置里的「默认回复语言」用作来信的固定源语言。聊天里临时选择的「回复语言」只影响草稿。控制行位于输入栏上方，不覆盖输入框、麦克风和发送按钮。

自动翻译只处理屏幕及其上下 160px 附近的消息，最多同时运行 2 个请求，等待队列最多 32 条。离开屏幕或移除的消息会退出待处理队列；移除的消息同时释放可见性监听。空闲时不扫描整页，输入文字和插件自己的界面更新也不会触发消息扫描；后台标签页暂停排队，回到前台后按可见区域处理。扩展无第三方运行依赖，不下载语言模型。

## 接口说明

这是独立开源实现，不包含 Chrome Web Store 商业扩展的私有后端、账号系统或 API 密钥。后台 service worker 提供统一的 `translate` 消息接口，当前支持以下服务适配器：

- `google`：Google Translate 公开端点，优先用于日常翻译，可能被网络或反自动化策略拦截
- `mymemory`：Google 失败时的免费回退服务，存在速率限制；自动模式下通过 Chrome 内置语言检测提供明确源语言，无法可靠识别时不会提交无效的 `auto` 语言对
- `deepl`：DeepL API，支持免费或 Pro endpoint，需要用户自己的 Key
- `openai`：OpenAI Chat Completions，需要 Key、Base URL 和模型
- `anthropic`：Anthropic Messages API；Claude Code 使用的客户端凭据不能直接当作此 API Key
- `gemini`：Google Gemini generateContent，需要 Key 和模型
- `doubao`：火山方舟 OpenAI 兼容接口，需要 Key、Endpoint ID 和 endpoint
- `qwen`：DashScope OpenAI 兼容接口，需要 Key 和模型
- `relay`：任意返回 OpenAI Chat Completions 格式的 HTTPS 中转站

请求失败时会尝试 Google/MyMemory 回退服务。收到 HTTP 429 后，该服务域名冷却至少 30 秒（最多 5 分钟），避免对限流端点持续发起请求。失败消息的自动重试也有 30 秒冷却，点击 `T` 可主动重试。

翻译前保护可识别的型号、金额及币种、规格和单位、邮箱、链接、常见链上标识符及换行，收到译文后按原样还原。标记丢失、被重复或被改动，或 AI 明确报告输出截断时，会尝试回退。回退译文不会冒充选定引擎的结果写入缓存。AI 翻译指令要求保留否定、疑问和不确定性，避免添加原文没有的承诺。专业术语或歧义句仍需结合原文判断。

消息文字仅在自动翻译或手动请求时发送给翻译服务，缓存和设置保存在本地。
API Key 仅写入 `chrome.storage.local`，不会提交到 Git，也不会注入 WhatsApp 页面。使用自定义中转站时，Chrome 会按该域名请求可选的 HTTPS host permission。

## 本地加载

1. 下载 [GitHub Releases](https://github.com/Leo-Kate/openchat-translator/releases) 页中的扩展 ZIP 并解压
2. 打开 Chrome 的 `chrome://extensions/` 并打开「开发者模式」
3. 选择「加载已解压的扩展程序」，指向包含 `manifest.json` 的目录
4. 打开或刷新 WhatsApp Web，输入栏上方会出现翻译控制；工具栏扩展图标可以调整语言和引擎

升级时，更新原来加载目录中的文件，在 `chrome://extensions/` 点击本扩展的「重新加载」，再刷新 WhatsApp 标签页。沿用同一个扩展和目录可保留本地设置。

**Quick start:** Download the extension ZIP from [GitHub Releases](https://github.com/Leo-Kate/openchat-translator/releases), extract it, then open `chrome://extensions/` → Developer mode → Load unpacked. Select the folder containing `manifest.json` and open WhatsApp Web. The controls above the composer are reply language, translate or restore draft, and pause or resume automatic translation. The settings UI is in Chinese; you can change the incoming target under 「我的语言」. No API key is needed for the default Google engine.

## 隐私与服务边界

启用自动翻译时，可见区域的消息文字会发送到选定或回退的第三方翻译服务；关闭自动翻译时，仅发送手动请求翻译的文字。扩展不运行自建服务器、不收集账号、不批量上传历史会话。翻译缓存和设置保存在 `chrome.storage.local`。免费服务有速率限制，可按需要配置自己的翻译 API。

WhatsApp 是 WhatsApp LLC 的商标。本项目与 WhatsApp、Meta 或 Chrome Web Store 上的任何商业扩展无隶属关系。

## 开发状态

当前版本为 `0.4.0`，无构建步骤、无运行依赖。草稿翻译结果在写入前核对对话、编辑内容和目标语言。中文输入法开始组字时会放弃未完成的草稿翻译。联系人标题已变、对话 ID 尚未更新时，不会沿用旧联系人的回复语言或通过快捷键自动发送。

监听器忽略插件界面和输入框的变化，其他变化合并处理；空闲时只做扩展有效性检查。缓存上限为 500 条且最多 500,000 个字符（缓存键与译文合计）。新版按需重新生成旧版缓存，避免绕过新的翻译校验。

`node --test tests/*.test.cjs`：28 项验证通过，覆盖扩展重载、关键字段完整性、服务端拒绝或截断、回退、缓存、去重和限流。

浏览器回归：用 Chrome 打开 [tests/browser-performance.html](tests/browser-performance.html)，先选择 `content.css`，再选择 `content.js`。隔离 Chrome 中 49 项通过，覆盖切换对话、输入法、320px 暗色布局、后台标签页、2 个并发和 32 条队列。模拟挂载 1,000 条历史消息，初次展示及滚动后共发出 8 个翻译请求，移除历史后释放了全部 1,000 个观察目标。连续 20 次空闲检查未增加消息扫描。

用正式后台代码真实请求 Google 免费端点，7 条合成样本均返回了有效译文。样本包含俄语、西语和英语来信、混合语言、链接、多行报价和中文译西语草稿；检查了金额、尺寸、型号、空行和「暂不发货／付款」的含义。

浏览器性能结果来自隔离页面，尚未测量已登录账号里大量真实聊天的 CPU 和内存。真实请求未使用任何聊天记录或付费 API Key。当前通过 GitHub 提供安装包。

## License

MIT，见 [LICENSE](LICENSE)。
