# OpenChat Translator for WhatsApp

一个独立的 Manifest V3 Chrome 扩展，为 WhatsApp Web 提供双向消息翻译。默认用免费服务把来信译成中文，也可以接入自己的 AI，按客户所在地区的习惯翻译回复。

[下载 v0.5.1 安装包](https://github.com/Leo-Kate/openchat-translator/releases/download/v0.5.1/openchat-translator-v0.5.1.zip) · [安装步骤](#本地加载) · [项目仓库](https://github.com/Leo-Kate/openchat-translator)

## 关注项目

打开仓库页面后，点击 **Watch → Custom → Releases** 只订阅版本更新，也可以选择 **All Activity**。欢迎通过 Issue 报告页面兼容性问题，请用合成样例代替真实聊天内容。

## 当前功能

- 逐条自动识别收到的消息并翻译为中文，客户交替使用俄语、西班牙语和英语也无需切换。悬停消息后点击 `T` 可手动翻译；自己已发出的消息只按需翻译
- 纯图片、视频、语音、文件、纯链接和常见钱包地址/交易哈希跳过；图片或视频有文字说明时，只翻译说明。普通句子中的链接原样保留
- 在 WhatsApp 输入框上方选择「回复语言」。能识别到对话 ID 时，选择会保存在本地，切回联系人时自动恢复；暂时识别不到时只在当前对话使用
- 点击「翻译草稿」或按 `Alt + Enter`，把译文放进输入框。再次点击可恢复原文，换一种回复语言可从原稿重新翻译。默认由你检查后发送；可在设置里启用快捷键直接发送
- 开启自动翻译后，可在输入框上方暂停或恢复当前对话的自动翻译。暂停时保留已有译文，仍可手动翻译；全局手动模式会隐藏暂停按钮
- 默认双语显示。取消「在译文上方保留原文」后，有译文才隐藏普通正文；点击译文旁的 `×` 或停用扩展即可看到原文。含可点击链接或混合媒体等内容的原文会保留
- 中文、英语、西班牙语、法语、德语、意大利语、葡萄牙语、日语、韩语、阿拉伯语、俄语和印尼语
- Google Translate 公开接口为默认引擎，MyMemory 可作为备用。消息和草稿会标出实际服务商
- DeepL、OpenAI、Anthropic/Claude、Gemini、豆包、通义千问和 OpenAI 兼容中转站可通过 API Key 接入
- 本地翻译缓存、颜色和字号设置
- 设置页「测试当前引擎」使用当前表单中的引擎、术语和目标地区试译示例，显示原文和译文。测试不会读取聊天，也不会切换备用服务
- 设置全部存储在浏览器本地

设置页为中文。收到的消息使用「我的语言」作为目标；关闭自动检测后，才把设置里的「默认回复语言」用作来信的固定源语言。聊天里临时选择的「回复语言」只影响草稿。当「我的语言」和「回复语言」都是中文时，可粘贴外语草稿，点击「翻译草稿」自动识别并译成中文。纯链接、纯数字和超过 5000 字的草稿会提示原因，不发起翻译。

工具栏紧邻输入框上方。点「翻译草稿」始终只改草稿。即使开启 `Alt + Enter` 直接发送，也只在翻译前后能从页头确认同一联系人、草稿未被编辑、主引擎给出新译文时尝试发送。翻译期间切走标签页会取消本次自动发送；长按不会重复触发。

自动翻译只处理屏幕及其上下 160px 附近的消息，最多同时运行 2 个请求，等待队列最多 32 条。离开屏幕或移除的消息会退出待处理队列；移除的消息同时释放可见性监听。空闲时不扫描整页，输入文字和插件自己的界面更新也不会触发消息扫描；后台标签页暂停排队，回到前台后按可见区域处理。扩展无第三方运行依赖，不下载语言模型。

## 让回复更符合当地习惯

1. 在「翻译引擎」选择 AI 服务商或兼容中转站。保留「自动检测客户语言」，来信按每条消息识别。回复时可为每个联系人选择美国或英国英语、西班牙／墨西哥／拉美西语、巴西或葡萄牙葡语。地区由你选择，不会根据一条消息推断客户国籍。
2. 在「翻译质量」里按需启用「使用腕表术语」。常规引擎翻译成中文时，扩展可在本地把腕表型号语境中的「41 mm 模型」校正为「41 mm 款」。AI 引擎还会参考更多行业术语。例如腕表语境中的 `crown` 指表冠、`movement` 指机芯、`model` 通常指款式或型号。也可以在「自定义术语和口吻」中写下常用译法，每行一条，最多 800 字。
3. 需要判断「这款」「另一只」等指代时，可开启「参考此前消息」。扩展只从当前对话附近挑选最多两条前文，不增加单独的翻译请求。无法核对消息所属对话时不附前文；草稿还要求能从聊天头独立确认对话 ID。
4. 点击「测试当前引擎」，比较「先别发货，能再检查一下表冠吗？」的原文和译文，确认暂停要求、提问和专业词都保留，再保存。如果只想使用指定服务，关闭「允许备用翻译」。

AI 翻译会要求使用目标地区的自然语序、称呼和语气，保留疑问、否定、条件和不确定性，不代答、不自行承诺。Google 和 MyMemory 使用基础语种；DeepL 的英、葡目标区分地区，墨西哥西语按拉美西语处理。自定义术语、口吻和前文仅用于 AI 引擎。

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

「允许备用翻译」默认开启。请求失败时会尝试 Google/MyMemory；备用译文会标明来源，即使开启快捷键直接发送，使用备用服务的草稿也需要手动发送。收到 HTTP 429 后，该服务域名冷却至少 30 秒（最多 5 分钟）。失败消息的自动重试也有 30 秒冷却，点击 `T` 可主动重试。

翻译前保护可识别的型号、金额及币种、规格和单位、邮箱、链接、常见链上标识符及换行，收到译文后按原样还原。标记丢失、被重复或被改动，或 AI 明确报告输出截断时，拒绝该结果。备用译文不会作为主引擎结果写入缓存。

消息文字仅在自动翻译或手动请求时发送给翻译服务，缓存和设置保存在本地。
API Key 仅写入 `chrome.storage.local`，不会提交到 Git，也不会注入 WhatsApp 页面。使用自定义中转站时，Chrome 会按该域名请求可选的 HTTPS host permission。

## 本地加载

1. 下载 [GitHub Releases](https://github.com/Leo-Kate/openchat-translator/releases) 页中的扩展 ZIP 并解压
2. 打开 Chrome 的 `chrome://extensions/` 并打开「开发者模式」
3. 选择「加载已解压的扩展程序」，指向包含 `manifest.json` 的目录
4. 打开或刷新 WhatsApp Web，输入栏上方会出现翻译控制；工具栏扩展图标可以调整语言和引擎

升级时，更新原来加载目录中的文件，在 `chrome://extensions/` 点击本扩展的「重新加载」，再刷新 WhatsApp 标签页。沿用同一个扩展和目录可保留本地设置。

**Quick start:** Download the extension ZIP from [GitHub Releases](https://github.com/Leo-Kate/openchat-translator/releases), extract it, then open `chrome://extensions/` → Developer mode → Load unpacked. Select the folder containing `manifest.json` and open WhatsApp Web. The controls above the composer are reply language, translate or restore draft, and pause or resume automatic translation. The pause control appears in automatic mode. For an incoming text pasted into the composer, select your own language as the reply language. The settings UI is in Chinese; you can change the incoming target under 「我的语言」. No API key is needed for the default Google engine.

## 隐私与服务边界

自动翻译会把屏幕附近的来信正文发送到所选翻译服务；关闭后只在手动翻译时发起消息翻译。允许备用翻译时，主引擎失败后，当前正文也可能发送给 Google 或 MyMemory。

「参考此前消息」和「使用腕表术语」默认关闭。开启前文后，自动翻译、手动翻译和草稿翻译都可能附带最多两条同一对话的前文，每条最多 240 字。可识别的金额、邮箱、链接等会被遮盖，但这不等于完整匿名化。前文和自定义术语只发给所选 AI，不发给备用服务。自定义术语保存在本地设置中；附带前文或自定义术语的翻译不写入本地翻译缓存。

扩展不运行自建服务器、不收集账号、不批量上传历史会话。常规翻译缓存和设置保存在 `chrome.storage.local`。可在弹窗中清空翻译缓存。免费服务有速率限制，使用自己的 API 时由所选服务商计费。

WhatsApp 是 WhatsApp LLC 的商标。本项目与 WhatsApp、Meta 或 Chrome Web Store 上的任何商业扩展无隶属关系。

## 开发状态

当前版本为 `0.5.1`，无构建步骤、无运行依赖。工具栏跟随输入框的排列顺序，修复被聊天背景挡住的问题。草稿翻译结果在写入前核对对话、编辑内容和目标语言。中文输入法开始组字时会放弃未完成的草稿翻译。联系人标题已变、对话 ID 尚未更新时，不会沿用旧联系人的回复语言或通过快捷键自动发送。

监听器忽略插件界面和输入框的变化，其他变化合并处理；空闲时只做扩展有效性检查。缓存上限为 500 条且最多 500,000 个字符（缓存键与译文合计）。新版按需重新生成旧版缓存，避免绕过新的翻译校验。

`node --test tests/*.test.cjs`：43 项验证通过，覆盖六种 AI 适配器的请求、地区选择、术语和前文范围、试译、关键字段完整性、服务端拒绝或截断、回退、缓存、去重、限流及换 Key 后的旧结果隔离。

浏览器回归：用 Chrome 打开 [tests/browser-performance.html](tests/browser-performance.html)，先选择 `content.css`，再选择 `content.js`。隔离 Chrome 中 60 项通过，覆盖带壁纸的有序布局、原生弹层、原文切换、同名联系人切换、前文隔离、备用草稿不自动发送、输入法、320px 暗色布局、后台标签页、2 个并发和 32 条队列。开启前文功能并模拟挂载 1,000 条历史消息，初次展示及滚动后共发出 8 个翻译请求，移除历史后释放了全部 1,000 个观察目标。连续 20 次空闲检查未增加消息扫描。

另用鼠标坐标在 900px 浅色、320px 深色两个隔离窗口选择中文、翻译和恢复草稿、暂停和恢复自动翻译。共 10 次点击均命中控件，发送次数为 0。

Google 免费端点实测 13 条合成样本均有返回，覆盖俄语、西语、葡语、英语、混合语言、多行报价和中文回复。对「先别发货，能再检查一下表冠吗？」这类明确暂停的开头，免费引擎会先分句。西语实测从「发货前」变为明确的「暂时不要发货」。该样本的称呼仍有正式与非正式混用，西语样本 `¿Cuánto cuesta el envío?` 译为「运费是多少？」。额外用同一句尺寸报价对比，开启腕表术语后「36 mm 模型」变为「36 mm 款」，`41 mm` 和 `280 USD` 保留。返回成功不代表每句翻译都准确。

浏览器性能结果来自隔离页面，尚未测量已登录账号里大量真实聊天的 CPU 和内存。真实请求未使用任何聊天记录或付费 API Key。当前通过 GitHub 提供安装包。

## License

MIT，见 [LICENSE](LICENSE)。
