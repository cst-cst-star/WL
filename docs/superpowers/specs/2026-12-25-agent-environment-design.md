# WL 对话改版设计：给 AI 一个环境，不给它步骤

- **日期：** 2026-12-25
- **状态：** 所有者已于 2026-12-27 批准
- **Decision mode:** brainstorm=human, spec=human, plan=human, implement=codex, review=codex
- **关系：** 修改 `2026-12-24-wl-v1-design.md`（下称“原设计”）的对话部分，替换的条目见第 9 节。阅读、解析、登录和出错处理不变。

标 **〔设计者定〕** 的没有问过所有者，可以随时改；其余来自所有者的要求或已确认的选择。

## 1. 为什么改

所有者试用里程碑 B 后说：“回答太固定了”。原因是 WL 在每次提问时附带一套教学规则，规定了讲解顺序、每次讲多少、侧问答几句。

所有者的目标：**给 AI 足够大的自由度，给 AI 以环境。** WL 提供材料、工具和边界，怎么讲由 AI 和所有者自己写的设定决定。

**做成这样就算失败**

- 回答又变得千篇一律，或者明显比平常用的 ChatGPT 单薄。
- WL 暗中加了所有者看不到的教学要求。
- 侧问打断或混进主对话。
- AI 改动了工作区以外的文件，或在电脑上运行了命令。

## 2. 使用时是什么样

```
┌ 教材 PDF ────┬ 主对话 ───────────────── [设定] ┐
│              │ 你：ARP 是怎么工作的？          │
│ [选中一段]   │  · 翻了第 159–160 页            │
│   → 问主对话 │  · 搜了网页                     │
│   → 侧问     │ AI：## 一句话                   │
│              │     ……                          │
│              │     ## 过程                     │
│              │     文字、公式、表格            │
│              │     [图解]                      │
│              │     文字接着图解往下讲          │
│              │     [demo：可以一步一步点]      │
│              │     ## 易错点                   │
│              │     ……                          │
│              │  网页来源 · 约 1.4 万 token     │
│              │        ┌ 侧问 ─────────── [×] ┐ │
│              │        │ 全新的对话           │ │
│              │        └──────────────────────┘ │
└──────────────┴─────────────────────────────────┘
```

**回答是一篇有结构的内容。** 图解和 demo 是其中的一部分，出现在讲到它们的位置，前后有文字衔接。结构由 AI 按问题决定，WL 不提供固定模板；简单的问题可以只答一段。

## 3. 设定

- 每本书一份，在主对话右上角打开，随时可改，下一次提问生效。
- 新书的设定预先填好一句：**“讲完整一些，配上图解、例子和易错点。”** 它就是试验中所有者选的方式 D。它完全可见，可以改，也可以清空。
- 设定原样发给模型。除此之外只有各个工具的用途说明，没有别的要求。
- 要看的范围也写在设定或问题里，例如“这次看第 159–160 页”。页码以阅读器显示的为准。
- 请求里的“详细程度”固定为高。〔设计者定：单独调高只多了约一成字数，但和设定配合时没有坏处〕
- 联网搜索有开关，每本书一个，默认打开。〔设计者定〕

## 4. 环境

AI 自己决定用不用工具、用哪个、用几次。

| 工具 | 作用 | 主对话 | 侧问 |
|---|---|---|---|
| 看目录 | 书名、目录、哪些页有文字、所有者正在看哪一节哪一页 | ✓ | ✓ |
| 读几页 | 读指定页的正文；没解析的页会明确说没有 | ✓ | ✓ |
| 搜教材 | 按关键词找段落 | ✓ | ✓ |
| 联网搜索 | OpenAI 提供，受开关控制 | ✓ | ✓ |
| 查学习记录 | 搜索和阅读这本书以前的主对话和侧问 | ✓ | ✗ |
| 工作区文件 | 列出、读取、写入 | ✓ | ✓ |

- **正文不再自动附带。** AI 需要时自己去读。所有者选中的内容（文字，必要时加原图）仍随问题发送。
- **步骤可见。** 每次翻书、搜索、写文件都显示在回答里，随回答一起保存；页码可以点，跳到那一页。
- **工作区：** 数据目录下每本书一个文件夹，AI 可以自由写。所有者也能在文件管理器里打开。

### 边界

- 只能写自己的工作区。指向外面的路径一律拒绝，并把原因告诉 AI。
- 没有运行命令的工具，也没有写 Obsidian 的工具。
- 教材和网页里可能有冒充指令的文字。防线是工具本身做不了危险的事，而不是在提示词里叮嘱。
- 联网时，搜索词由 AI 决定，可能包含教材或问题里的内容；不想发出去就关掉开关。
- 一次提问最多向模型请求 40 轮、最长 10 分钟，只为防止停不下来。随时可以点“停止”。〔设计者定〕
- 单次工具结果最多 6 万字，一次提问的工具结果合计最多 30 万字；超出时告诉 AI 缩小范围。〔设计者定〕

## 5. 主对话

- 每节一个对话，关掉 WL 再打开还能接着聊。去掉“开始讲解”“继续讲”按钮，想让它讲就直接说。〔设计者定〕
- 每次提问都带上这个对话之前的问答。以前翻书得到的原文不重发，AI 需要时重新读，这样能省额度。〔设计者定〕
- 历史超过 12 万字时，最早的问答不再发送；界面上仍能看到，AI 也能用“查学习记录”找回。〔设计者定〕
- 换一节后，AI 不会自动知道别处聊过什么，但可以自己查。
- 每个回答后面显示用量。

## 6. 侧问

> 关闭后的去处和树形界面已改，见 `2026-12-28-side-questions-design.md`。

- 全新的小窗，浮在主对话上面。不带设定，也不带主对话的记录。
- **问哪边和选没选中内容互不相关（所有者，2026-12-27）。** “侧问”和“问主对话”两个按钮一直都在；没选中就只发问题，选中了教材或回答里的一段就连它一起发。
- 可以在窗口里连续追问。主对话正在回答时也能开。
- 点关闭就从界面上消失，不提供重新打开的列表；正在写的回答随之停止。
- 后台保留问题、回答，以及起点（教材第几页的哪段，或主对话哪个回答里的哪句话；没选中时没有起点，只记在哪一节）。**这次不做树形界面**，但树需要的关系都已存下。
- 侧问内容不会自动进入主对话；AI 只有主动查学习记录时才会看到。

## 7. 回答里的内容

| 内容 | 怎么显示 |
|---|---|
| 文字、标题、列表、表格、公式、代码 | 已有 |
| 图解 | 流程图、时序图等由文字描述画出，或显示 AI 写的 SVG 图片 |
| demo | AI 写的网页，嵌在讲到它的位置，可以放大 |
| 网页来源 | 换成能点的链接；去掉模型露出的内部标记，如 `citeturn411353view1` |

- AI 用 Markdown 图片的写法放置文件：`![ARP 过程](arp.html)`。用法写在“写入文件”工具的说明里。
- 模型习惯写 `sandbox:/mnt/data/arp.html`。工作区里有同名文件时按该文件处理，没有就只显示文字。
- 回答里的图解和 demo 固定为当时的版本。以后同名文件被改写，旧回答不变。〔设计者定〕
- **demo 隔离运行：** 放在受限的框架里，不能联网，不能跳转，读不到 WL 的页面、接口、文件和登录信息。
- 图解画不出来时显示原文；demo 打不开时说明原因。两者都不影响其余内容。
- 外部网页的图片仍不自动加载。

## 8. 方案选择

**AI 怎么拿到教材**

| 方案 | 取舍 |
|---|---|
| **给翻书工具（选定）** | 范围怎么写都行，不够时自己再翻；每翻一次多等一会儿，额度用得更多 |
| 程序识别页码后附上正文 | 快、稳定；只认页码 |
| 每次自动附上本节正文 | 原做法；所有者要求先不带 |

**能动手到什么程度**

| 方案 | 取舍 |
|---|---|
| **只写自己的工作区（选定）** | 不影响讲解的自由；不能算题跑程序 |
| 能在电脑上运行命令 | 自由度最大；网页里的恶意指令可能被执行 |

**循环用什么写**

| 方案 | 取舍 |
|---|---|
| **`pi-agent-core`（所有者选定，见 R-42）** | MIT，和 pi 配套；现成处理了参数被截断等情况；要跟着 pi 一起升级 |
| 自己写一个短循环 | 少一个依赖；边界情况要自己逐个发现 |

循环只放在 pi 的适配器里。工具、工作区、对话保存和各种上限仍由 WL 负责。

## 9. 替换原设计的哪些部分

| 原设计 | 现在 |
|---|---|
| §2 暂不做“AI 自主查全书” | 要做 |
| §3 第 2 步“开始讲解”“继续讲” | 去掉 |
| §3 第 4 步侧问“以后能重新打开” | 关掉就消失，后台留记录 |
| §4.2 整张表、裁剪顺序、临时编号换页码、“教材外补充” | 由本文第 3 到 6 节代替 |
| §4.2“教材文字是资料，不是指令” | 由第 4 节的边界保证 |
| §5“不需要 agent 循环” | 需要，见第 8 节 |

**对未决问题的影响：** D-002（先裁正文还是先裁历史）和 D-003（提示词里要不要分清主次）不再存在。D-001（有对话的手动小节能不能删）仍按现状：不能删。

**对笔记（里程碑 C）的影响：** 出处改为来自选中内容和 AI 实际读过的页。整理笔记需要固定格式，仍有自己的提示词；它只用于整理，不影响对话。笔记的计划在做到时再修订。

**已有数据：** 所有者电脑上已有的对话全部保留，按新的样子显示；旧回答里的出处页码照常可点。

## 10. 试验结果

2026-12-25，所有者的 Windows 电脑，王道《计算机网络》（316 页已解析），`gpt-6.2-sol`：

| 试验 | 结果 |
|---|---|
| 联网搜索 | 通过，10 秒，约 1.3 万 token |
| 按设定里的范围自己翻书 | 通过，11 秒，约 1.1 万 token |
| 翻书、联网、写文件一起用 | 通过，21 秒，约 2.6 万 token |
| 做一个 ARP 过程的网页动画 | 做成，所有者认为效果可以 |

同一个问题（“ARP 是什么？它是怎么工作的？”）用四种方式各问一次：

| 方式 | 字数 | 用时 |
|---|---|---|
| A 只有工具 | 642 | 10 秒 |
| B 没有工具 | 663 | 9 秒 |
| C 详细程度调高 | 717 | 11 秒 |
| D 详细程度高，设定要求图解、例子和易错点（所有者选定） | 1785 | 28 秒 |

工具不是回答变短的原因；最有用的是所有者自己的要求。每种只试了一次，数字只说明大致差别。

2026-12-27，B2 图解，真的 WL 加假的模型，无头 Chromium：

| 试验 | 结果 |
|---|---|
| 流程图、时序图、状态图、AI 写的 SVG | 都显示在回答里，中文正常；回答写完后仍停在末尾 |
| 宽 3186 像素的流程图 | 缩到对话的宽度；点一下按原始大小横向滚动，再点缩回 |
| 语法写错的图、漏了 `xmlns` 的 SVG | 分别显示原文、打开文件的链接，其余内容不受影响 |
| 图里夹带 `themeCSS`、`onerror`、`javascript:` 链接，SVG 里有脚本和外部图片 | 没有对外请求，没有脚本执行 |

里程碑 B2 在所有者的 Windows 电脑上试用通过（2026-12-27）：图解和 SVG 直接显示在回答里，内容和滚动没有问题。

2026-12-28，B3 demo，真的 WL 加假的模型，无头 Chromium 161 和 Firefox 162，两者结果相同：

| 试验 | 结果 |
|---|---|
| 运行、操作、放大、缩回、停止 | 都正常；计数在放大和缩回后不丢，点“运行”后页面不跳 |
| 侧问的回答还在写时运行 demo | 写完后仍是同一个框架，状态不丢；放大后按 Esc 只缩回，侧问不关闭 |
| 文件的固定版本被删掉 | 显示“这个演示打不开：找不到这个文件。”和“重试”，前后的正文不受影响 |
| demo 请求 WL 的接口和外部网址、加载外部图片、内嵌外部框架、读 WL 的页面和存储 | 都被挡住 |
| demo 打开新窗口、提交表单、替换整个标签页、自己全屏、跳到带数据的外部网址 | 都被挡住；监听的外部服务没有收到任何请求 |
| demo 死循环、不停抢焦点（只试隔离设置，不经过 WL） | Chromium 不受影响；Firefox 的页面会卡住，输入框打不进字。demo 不会自己运行，所以重新打开这一节不会再卡 |

里程碑 B3 在所有者的 Windows 电脑上试用通过（2026-12-28），所有者回复“没问题”。对话改版的三个阶段（B1 到 B3）到此全部完成；下一步是笔记（里程碑 C），动手前先修订 `2026-12-24-wl-v1.md` 的 Task 10–12。

**还没有验证：** 长对话里的速度和额度；所有者用一段时间后是否仍觉得自由。

## 11. 分阶段

| 阶段 | 完成后你能做什么 |
|---|---|
| B1. 自由对话 | 写设定，AI 自己翻书、联网、查记录、写工作区；侧问用完即关；没有露出的内部标记 |
| B2. 图解 | 流程图、时序图和 SVG 直接出现在回答里 |
| B3. demo | 可操作的网页嵌在回答里，隔离运行 |

每个阶段都由所有者在 Windows 上试用。B1 和 B2、B3 之间，AI 写的网页先显示为文件链接，点开后在新标签页里打开，同样隔离。〔设计者定〕

**这次不做：** 侧问的树形界面、看整页图片的工具（需要时框选那一块）、运行代码、新的教学规则。

## 12. 测试

自动测试不联网，用假的模型。必须覆盖：

- 发给模型的内容里，除了设定、工具说明、选中内容和问答，没有别的文字；设定清空后就没有任何要求。
- 工作区外的路径写不进去，包括 `..`、绝对路径、Windows 盘符和指向外面的链接。
- 循环在停止、超时、超过轮数时结束，已写出的文字和步骤都保留。
- 工具出错时，AI 能看到原因并继续。
- 侧问的请求里没有主对话和设定；关闭后仍有记录和起点。
- demo 不能联网，不能访问 WL 的接口。
- 旧数据库升级后，原来的对话还在。

## Decision log

编号接着原设计：`R-1` 到 `R-40`、`D-001` 到 `D-003` 在 `2026-12-24-wl-v1-design.md`。

### R-41 · 所有者批准本设计，决策方式沿用第一版
- **Why:** 2026-12-27 所有者回复“YES”。交付说明里写明实现和审查仍由 Codex judge 把关，要换方式请一并提出。原设计的 D-001 按“不能删除”执行；D-002、D-003 随固定提示词一起取消。
- **Cost if wrong:** 低，改一行。

### R-42 · 循环用 `pi-agent-core` 1.11.0，不自己写
- **Why:** 2026-12-27 所有者回复“用 pi”。读过它的循环源码：结构与原计划相同，另外处理了回答被截断时工具参数不完整的情况，并支持途中插话。符合所有者“往优秀开源项目靠或者直接使用其成果”的原则。被否决的是自己写循环。
- **Cost if wrong:** 中，换掉适配器里的循环，WL 其余部分不变。

### R-43 · pi 的适配器分成两个文件；每一轮结束报告一次用量
- **Why:** `pi.ts` 管登录、模型和出错说明，`pi-agent.ts` 管一次提问里的循环，各自都能单独读懂；ESLint 只放行这两个文件引用 pi。计划只写了回答结束时报告用量；每轮报告后，被停止的回答也能显示已经用了多少。
- **Cost if wrong:** 低，内部划分。

### R-44 · 详细程度、`reasoning` 和联网只在用 ChatGPT 套餐时发送
- **Why:** 只在这个服务上试验过；其他服务可能不认这些设置而拒绝整个请求。计划只写了联网和详细程度，这里把 `reasoning` 也算上。
- **Cost if wrong:** 低，其他服务的回答可能简短一些。

### R-45 · 回答里的文件地址由 `shared/files.ts` 统一识别
- **Why:** 后端要据此固定文件版本，界面要据此生成链接，两边必须认同一套写法（`arp.html`、`./arp.html`、`sandbox:/mnt/data/arp.html`）。计划的文件表里没有这个文件。
- **Cost if wrong:** 低，移动一个小函数。

### R-46 · 侧问窗口只盖住对话，主对话的输入框一直可用；同时只有一个侧问
- **Why:** 这样侧问开着时也能继续问主对话，或对新选中的内容再开一个侧问。新的会代替旧的，旧的按“关闭”处理：停止回答，保留记录。换到另一节时窗口也会消失，但正在写的侧问会在后台写完，因为那不是点了“关闭”。
- **Cost if wrong:** 低，只影响窗口位置。

### R-47 · 能运行脚本的文件套一层外壳页打开
- **Why:** 第 7 节要求 demo 不能跳转。浏览器没有办法让一个标签页禁止自己跳转，demo 可以把内容拼进外部网址带出去。外壳页里放一个受限的框架，由外壳的 `frame-src 'self'` 管住框架能去的地方；内容本身的地址拒绝直接在标签页里打开。只涉及 HTML 和 SVG，图片和文字照旧。
- **已知缺口：** 在 Chromium 里实测，改网址、自动刷新、链接、表单、新窗口、内嵌框架都出不去；只有 WebRTC 还能向外发 UDP 包，管它的 CSP 指令 `webrtc 'block'` 浏览器还不支持。要利用它，得有人先骗 AI 写出专门的网页，再由所有者打开；能带出去的只有 AI 写进网页里的内容。
- **Owner ruling (2026-12-27):** 接受 WebRTC 这个缺口，等浏览器支持后再关；另一个选择是禁止 demo 运行脚本，会让按钮和分步演示失效。
- **Cost if wrong:** 低，只影响文件怎么显示。

### D-001 · implement · T0 · codex · escalate
- **Question:** Should the server check that the quoted words of a side question really occur in the answer they are said to come from?
- **Options:** A — No check of the words: the message must be an answer of this section, the words are what the learner marked; B — Compare letters and digits only, after removing Markdown marks, and refuse a quote that does not occur
- **Recommendation:** A · **Claude tier:** T1
- **Request:** {"stage":"implement","kind":"design","question":"Should the server check that the quoted words of a side question really occur in the answer they are said to come from?","options":[{"id":"A","summary":"No check of the words: the message must be an answer of this section, the words are what the learner marked","pros":["Never refuses a valid quote","Nothing depends on the words being exact: they are sent as the learner's own turn, select no data and grant nothing"],"cons":["A client other than the page can store words that are not in the answer"]},{"id":"B","summary":"Compare letters and digits only, after removing Markdown marks, and refuse a quote that does not occur","pros":["The stored origin is known to match for plain text"],"cons":["Marked words with formulas, tables or links are rendered differently from the raw Markdown, so valid quotes would be refused or need a renderer on the server"]}],"recommendation":"A","claude_tier":"T1","touched_paths":["app/server/study/service.ts"],"context":"Review finding F-4, declined once and still unresolved. WL is a single-user app on 127.0.0.1 that refuses requests from other origins, so the only client is its own page, which takes the words from the browser selection."}
- **Clauses:** P-4.1, P-4.5, P-5.1, P-2.1, P-3.4 · **Confidence:** high
- **Sources:** https://www.w3.org/TR/annotation-model/#text-quote-selector (The W3C annotation model anchors quotations using normalized selected text and optional surrounding context. Removing all punctuation does not establish equivalent provenance.)
- **Rationale:** The original milestone B plan already defines openSide and its persisted messageId/quote origin. Adding rejection changes an existing operation’s accepted inputs, and the snapshot cannot establish that this is reversible without changing main. A leaves provenance unchecked. B can reject genuine rendered selections and accept materially different formulas after punctuation removal. Correctness and traceability therefore require an owner ruling on the existing contract.
- **Reasons:** tier T0; codex escalated
- **Owner ruling (2026-12-27):** A。所有者回复“不核对”。

### D-002 · implement · T0 · codex · escalate
- **Question:** May the Goal and Stack paragraphs of CLAUDE.md be updated to describe the free conversation?
- **Options:** A — Keep the update: the AI works freely with tools and gets only the instructions the learner wrote; the agent loop comes from pi; B — Restore the old text, in which the AI explains the section in the book's order
- **Recommendation:** A · **Claude tier:** T0
- **Request:** {"stage":"implement","kind":"design","question":"May the Goal and Stack paragraphs of CLAUDE.md be updated to describe the free conversation?","options":[{"id":"A","summary":"Keep the update: the AI works freely with tools and gets only the instructions the learner wrote; the agent loop comes from pi","pros":["Later sessions read the direction the owner approved","The approved plan 2026-12-27-free-conversation.md, Task 8, names this edit"],"cons":["CLAUDE.md is a governing document"]},{"id":"B","summary":"Restore the old text, in which the AI explains the section in the book's order","pros":["No change of a governing document on this branch"],"cons":["Contradicts the approved design"]}],"recommendation":"A","claude_tier":"T0","touched_paths":["CLAUDE.md"],"context":"Review finding F-26. No rule of CLAUDE.md changes, only the description of the goal and of the stack."}
- **Reasons:** claude tier T0
- **Owner ruling (2026-12-27):** A。所有者回复“更新”。

### R-48 · 没保存的设定在收起面板后保留
- **Why:** 收起面板常常只是为了看一眼教材或对话，写到一半的文字不该丢。没有改动时每次打开都重新读取，避免用旧内容盖掉另一个标签页里保存的设定。
- **Cost if wrong:** 低。不想要的草稿要自己改回来，或刷新页面。

### R-49 · 工作区逐层拒绝链接，不用 `realpath`
- **Why:** 从放全部工作区的 `workspaces` 目录开始，每一层都不许是链接，所以路径不会离开工作区，效果与计划写的 `realpath` 检查相同，还能说明是哪里不行。想把数据放到别处，改 `WL_DATA_DIR`。
- **Cost if wrong:** 低。补一处检查即可。

### R-50 · 三处接口细节与计划不同
- **Why:** 工具的说明直接写在 `AgentTool` 里，没有单独的 `ToolSpec`，因为只有一处使用；`versionUrl` 是独立函数，因为它只拼地址，不发请求；工作区文件名连同文件夹不超过 150 字，给 Windows 的 260 字路径上限留出余地。
- **Cost if wrong:** 低，改动都在一两个文件内。

### R-51 · 长对话和长文件分段读取
- **Why:** 单次工具结果有上限，原来超出的部分 AI 无法再读到。现在每段 5 万字，AI 用 `part` 要下一段；每次提问合计 30 万字的上限不变。
- **Cost if wrong:** 低，只影响两个工具的参数。

### R-52 · 主对话的问题也能引用回答里的一段，引用和问题存在一起
- **Why:** 所有者要求选中与否都能问两边。选中教材原来就能问主对话，选中回答则没有地方保存，所以给消息表加两列（数据库版本 7，旧数据不变）。发给模型时沿用侧问的 `<quoted_answer>` 包装，不加别的文字。按钮名字固定，Enter 总是问主对话；以前选中回答时 Enter 会开侧问。
- **Cost if wrong:** 低，两列可以留空不用。

### R-53 · 图解和 SVG 一律以 `<img>` 显示，由 Mermaid 13.0.0 画
- **Why:** 所有者批准的 B2 计划。浏览器不执行图片里的脚本，也不加载图片引用的外部内容，不必靠清洗 SVG 保证安全。13.0.0 比 12.4.1 小（39 MB 对 208 MB），并忽略图里夹带的 `themeCSS`。代价是图里的字不能选中，而且这个版本 2026-12-16 才发布。
- **Cost if wrong:** 低，换版本或换画法只动 `app/web/diagram.ts`。

### R-54 · 与 B2 计划不同的两处：不设 `secure` 和 `htmlLabels`；`Markdown` 多一个 `arriving` 参数
- **Why:** 计划里的这两项设置来自 Mermaid 12。13.0.0 去掉了 `htmlLabels` 和 `themeCSS`，安全等级等设置固定不能由图的文字修改，类型检查也不接受 `htmlLabels`。Streamdown 只有知道回答还在写时才判断代码块是否写完，所以要把状态传进去。
- **Cost if wrong:** 低，各是一两行。

### R-55 · `write_file` 的说明里加一句 Mermaid 用法
- **Why:** 所有者批准的 B2 计划。AI 不知道 WL 会画图就很少会用；设计只允许设定和工具说明两处文字，而设定是所有者的。
- **Cost if wrong:** 低，删一句。

### R-56 · 对话只在所有者往上翻时停止跟随末尾
- **Why:** 真浏览器检查发现，图片撑高内容后，浏览器才报告上一次滚动；原来只看离末尾多远，会把它误当成往上翻，从此不再跟随。现在离末尾超过 80 像素、而且位置比上次更靠上，才停止跟随；回到末尾附近就恢复。计划只写了图片加载后滚到末尾。
- **Cost if wrong:** 低，只影响滚动。

### D-003 · implement · T0 · codex · escalate
- **Question:** May WL rely on Mermaid 13's own fixed protection instead of the 'htmlLabels: false' and extended 'secure' list the approved B2 plan names?
- **Options:** A — Keep the implementation: securityLevel strict, no htmlLabels and no secure list; the result is only ever shown as an <img>; B — Follow the plan's text by passing both settings anyway, with a type assertion
- **Recommendation:** A · **Claude tier:** T0
- **Request:** {"stage":"implement","kind":"design","question":"May WL rely on Mermaid 13's own fixed protection instead of the 'htmlLabels: false' and extended 'secure' list the approved B2 plan names?","options":[{"id":"A","summary":"Keep the implementation: securityLevel strict, no htmlLabels and no secure list; the result is only ever shown as an <img>","pros":["Uses only settings that the types of Mermaid 13.0.0 know","In a real browser a diagram with securityLevel loose, themeCSS with an outside address, onerror and a javascript: link made no outside request and ran no script","The <img> and WL's content policy still hold if Mermaid's protection fails"],"cons":["Differs from the text of the approved plan","A later Mermaid version could bring such settings back, so the browser check has to be repeated on an upgrade"]},{"id":"B","summary":"Follow the plan's text by passing both settings anyway, with a type assertion","pros":["Matches the plan literally","Would apply again if a later version honours them"],"cons":["Settings outside the typed options suggest a protection that is not known to exist","Needs a cast around the type check"]}],"recommendation":"A","claude_tier":"T0","touched_paths":["app/web/diagram.ts"],"context":"Review finding F-1 on R-54. The plan's settings were taken from Mermaid 12."}
- **Reasons:** claude tier T0
- **Owner ruling (2026-12-27):** A。所有者回复“A”。以后升级 Mermaid 时重做一次浏览器里的恶意内容检查。

### R-57 · demo 点“运行”才启动，用浏览器全屏放大，高度固定，并把大小告诉 AI
- **Why:** 所有者 2026-12-28 批准的 B3 计划。R-47 接受 WebRTC 缺口的前提是由所有者打开；试验中，Firefox 会被死循环的 demo 卡住整个页面，自动运行会让那一节再也打不开。全屏不移动框架，操作到一半的状态不丢。高度固定为 416 像素，不必往 AI 的网页里加脚本；`write_file` 的说明写明大小，AI 才能适应。
- **Cost if wrong:** 低，都在 `app/web/Demo.tsx`、样式和一句工具说明里。

### R-58 · 没运行时也显示“在新标签页打开”
- **Why:** 计划只写了运行时有这个链接。没运行时也需要它：Firefox 里可以先在单独的标签页里试，不想占用回答的位置时也能直接打开。
- **Cost if wrong:** 低，加一个条件。

### R-59 · demo 的外层 `span` 用纵向 `flex`，不用计划写的 `block`
- **Why:** 全屏时框架要占满标题栏以外的高度，`flex` 直接做到；用 `block` 得把标题栏的高度写死来计算。`span` 仍然可以放在 `<p>` 里，平时的高度由 `.demo-page` 固定。审查意见 F-2 指出这一处没有记录。
- **Cost if wrong:** 低，只是样式。
