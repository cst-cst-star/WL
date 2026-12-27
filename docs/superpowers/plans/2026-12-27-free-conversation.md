# B1 自由对话 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 主对话像平常的 ChatGPT 一样自由：只发所有者自己写的设定，AI 用工具自己翻书、联网、查记录、写工作区；侧问是用完即关的全新小窗。

**Architecture:** `tutor/` 里新增一个短循环：问模型 → 执行它要的工具 → 把结果交回去，直到它不再要工具。循环只认识 `ModelClient` 和 `Tool` 两个接口；pi 仍只在适配器里，写文件只在工作区适配器里。`StudyService` 继续负责保存、停止、排队和推送，只是把“一次请求”换成“一次循环”。

**Tech Stack:** 不加新依赖。Node ≥22.19、TypeScript 6.0.3、Hono、`node:sqlite`、Zod 4、React 19、Streamdown、pi-ai 1.11.0、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-25-agent-environment-design.md`（下称“设计”）。未被它替换的部分仍看 `2026-12-24-wl-v1-design.md`。

**范围：** 只做 B1。图解（B2）和 demo 嵌入（B3）各自另写计划。分支 `feat/wl-v1-tutor`。

## Global Constraints

- 发给模型的文字只有：设定原文、工具说明、选中的内容、问答。侧问没有设定、没有主对话、没有查记录的工具。
- 新书的设定预填“讲完整一些，配上图解、例子和易错点。”；联网默认打开；详细程度固定 `high`，`reasoning` 固定 `medium`。
- 一次提问最多 40 轮、10 分钟；单次工具结果最多 60,000 字，合计最多 300,000 字；历史最多 120,000 字，超出时从最早的一问一答开始不发。
- 模型只见临时编号（对话 `c1`、`c2`……），正式编号由程序生成。
- 只有 `app/server/adapters/pi.ts` 能 import `@earendil-works/*`；只有 `app/server/adapters/workspace.ts` 读写工作区。没有运行命令的工具，没有写 Obsidian 的工具。
- 不自动改用付费 key。日志不含正文、搜索词、文件名、令牌和模型隐藏推理。
- 数据库只追加第 6 版迁移，不改前 5 版：第 5 版已经在所有者的电脑上。
- 自动测试不联网，用假模型。界面和报错用中文；代码、注释、提交信息、工具说明用英文；提交不加 Claude 署名。
- 计划外的决定按 `R-41` 起编号，记在设计的 Decision log 里，和代码同一个提交。

## Review Focus

1. AI 写文件到 `C:\`、`..\`、`CON`、`a.txt:b`，或工作区里有指向外面的链接：全部拒绝，AI 看到原因后能换个名字继续。（Task 2）
2. AI 正在翻书或联网时点“停止”、关掉 WL：已写的文字和步骤都在，标为中断，可以重试。（Task 5）
3. AI 写的网页里有恶意脚本：读不到 WL 的接口和登录信息，也发不出网络请求。（Task 2）
4. 旧数据库升级：以前的对话、出处页码、侧问都在，能接着聊。（Task 1）
5. 内部标记 `citeturn…` 被切成几段到达：界面上一刻也不闪现，前后的正常文字不丢。（Task 5）

## 文件结构

| 文件 | 变化 | 职责 |
|---|---|---|
| `app/shared/contracts.ts` | 改 | 新增 `Step`、`WebSource`、`FileRef`、`Usage`、`BookSetting` |
| `app/server/db.ts` | 改 | 第 6 版迁移 |
| `app/server/study/store.ts` | 改 | 存取设定、步骤、用量；列出和搜索以前的对话 |
| `app/server/adapters/workspace.ts` | 新 | 每本书的工作区：路径限制、读写、固定版本 |
| `app/server/http/files.ts` | 新 | 隔离地提供 AI 写的文件 |
| `app/server/tutor/model.ts`、`adapters/pi.ts` | 改 | 工具调用、联网、详细程度 |
| `app/server/tutor/tools.ts` | 新 | 工具的说明、参数和执行 |
| `app/server/tutor/converse.ts` | 新 | 循环和它的上限 |
| `app/server/tutor/request.ts` | 新，代替 `context.ts`、`prompts.ts` | 拼出一次提问的内容 |
| `app/server/tutor/markers.ts` | 新，代替 `citations.ts` | 去掉内部标记 |
| `app/server/study/service.ts` | 改 | 用循环代替单次请求 |
| `app/web/BookSettings.tsx`、`Steps.tsx` | 新 | 设定面板；步骤、来源、用量 |
| `app/web/Chat.tsx`、`SideChat.tsx`、`Conversation.tsx`、`Markdown.tsx`、`Workspace.tsx`、`api.ts` | 改 | 见 Task 6、7 |

```
提问 → request.ts 拼内容 → converse.ts ─┬→ ModelClient（pi）→ 文字 → markers.ts → 保存、推送
                                        └← tools.ts 的结果 ←（要工具时）
```

---

### Task 1: 数据：设定、步骤和用量

**Files:**
- Modify: `app/shared/contracts.ts`、`app/server/db.ts`、`app/server/study/store.ts`
- Test: `app/tests/study-store.test.ts`（新）

**Interfaces:**
- Produces（契约，均为 Zod）：

```ts
Step = discriminatedUnion("kind", [            // 每种都另有 failed: boolean
  { kind: "contents" }, { kind: "pages"; from: Page; to: Page }, { kind: "book"; words: string },
  { kind: "web"; query: string | null; url: string | null }, { kind: "history"; words: string | null },
  { kind: "files" }, { kind: "read"; name: string }, { kind: "write"; name: string }])
WebSource = { url: string /* http(s) */; title: string }
FileRef = { name: string; version: string /* 64 位小写十六进制 */ }
Usage = { input: number; cached: number; output: number }
BookSetting = { text: string /* ≤ 20_000 */; webSearch: boolean }
Message 增加: steps: Step[]; sources: WebSource[]; files: FileRef[]; usage: Usage | null
Question 增加: page: Page | null               // 提问时阅读器显示的页
```

- Produces（`StudyStore`）：

```ts
setting(bookId: string): BookSetting
saveSetting(bookId: string, setting: BookSetting): void
viewedPage(messageId: string): number | null
pastConversations(bookId: string): { thread: Thread; sectionTitle: string; messages: Message[] }[]  // 按建立先后；没有消息的不算
addQuestion(threadId, text, selectionId, page: number | null)
```

- 第 6 版迁移：`books` 加 `setting TEXT NOT NULL DEFAULT '讲完整一些，配上图解、例子和易错点。'`、`web_search INTEGER NOT NULL DEFAULT 1`；`messages` 加 `steps`、`sources`、`files`（`TEXT NOT NULL DEFAULT '[]'`）、`usage TEXT`、`page INTEGER`。

- [ ] **Step 1:** 写失败的测试：
  - `an older database keeps its conversations and gains the setting`：用前 5 版 SQL 建库并放入一问一答、一条出处、一个侧问，再 `openDb`；断言消息文字和 `citations` 不变，`steps` 为 `[]`，`usage` 为 `null`，设定等于预填的那句，`webSearch` 为 `true`。
  - `an emptied setting stays empty`：存 `{ text: "", webSearch: false }` 后读回相同，另一本书不受影响。
  - `steps, sources, files and usage come back as they were stored`。
  - `past conversations are listed in the order they began, without the ones never asked`。
- [ ] **Step 2:** 运行 `npx vitest run tests/study-store.test.ts`，Expected: FAIL（没有 `setting`）。
- [ ] **Step 3:** 实现。旧版库由测试直接执行 `MIGRATIONS.slice(0, 5)` 得到，为此从 `db.ts` 导出 `MIGRATIONS`。
- [ ] **Step 4:** 运行全部测试，Expected: PASS；提交 `feat(study): store a setting per book and the steps of an answer`

---

### Task 2: 工作区和隔离的文件地址

**Files:**
- Create: `app/server/adapters/workspace.ts`、`app/server/http/files.ts`
- Modify: `app/server/http/app.ts`
- Test: `app/tests/workspace-files.test.ts`、`app/tests/http-files.test.ts`

**Interfaces:**
- Produces:

```ts
class Workspaces { constructor(root: string, versionsDir: string); of(bookId: string): Workspace }
interface Workspace {
  readonly folder: string;
  list(): { name: string; bytes: number }[];          // 名字用 "/"，按名字排序
  read(name: string): string;                         // 只读文本；二进制报 file_not_text
  write(name: string, content: string): FileRef;      // 覆盖同名文件，同时存一份固定版本
  freeze(name: string): FileRef | null;               // 现有文件的固定版本；没有这个文件或名字不合法时为 null
}
Workspaces.version(sha: string): Buffer | null
```

- Produces（接口）：`GET /api/files/:version/:name`
- 固定版本按内容的 SHA-256 命名，存在 `<dataDir>/file-versions/`；工作区在 `<dataDir>/workspaces/<bookId>/`。同样的内容只存一份。

- [ ] **Step 1:** 写失败的工作区测试：

```ts
test.each(["../a.txt", "a/../../b", "/etc/x", "C:\\x.txt", "C:x", "\\\\host\\share\\x", "..\\a", "a.txt:b", "CON", "con.txt", "dir/NUL.html", "a.", "a ", "", ".", "a\0b"])
  ("%j is refused", (name) => { expect(() => space.write(name, "x")).toThrow(expect.objectContaining({ code: "outside_workspace" })); });
```

  另写：文件夹链接和文件链接指向外面时，读和写都拒绝，外面的文件不变；`图/过程.html` 能写能读；写两次同名文件后，第一次的 `version` 仍取得到旧内容；内容超过 2 MB 报 `file_too_large`；`list()` 不跟随链接。
- [ ] **Step 2:** 写失败的接口测试：
  - 网页返回 `text/html`，响应头的 CSP 逐字等于 `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:`，不被全局 CSP 覆盖；另有 `referrer-policy: no-referrer`、`x-content-type-options: nosniff`。
  - `.svg` 为 `image/svg+xml`，`.png/.jpg/.gif/.webp` 为对应图片类型，其余一律 `text/plain`。
  - 不存在或格式不对的版本返回 404；Origin 为 `null` 的请求访问 `/api/books` 仍被拒绝。
- [ ] **Step 3:** 运行两个文件，Expected: FAIL；实现后 PASS。路径先按 `/` 和 `\` 拆开逐段检查，再对已存在的最深一层用 `realpath` 确认仍在工作区内。
- [ ] **Step 4:** 提交 `feat(server): give the AI a folder of its own and serve its files in isolation`

---

### Task 3: 模型接口支持工具和联网

**Files:**
- Modify: `app/server/tutor/model.ts`、`app/server/adapters/pi.ts`、`app/server/study/service.ts`（只改调用处）、`app/tests/fixtures/fake-openai.ts`
- Test: `app/tests/pi.test.ts`

**Interfaces:**
- Produces:

```ts
type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> /* JSON Schema */ };
type ToolCall = { id: string; name: string; input: unknown };
/** One round's answer. `original` is the library's own record, handed back unread in the next round. */
type Reply = { calls: ToolCall[]; original: unknown };
type ChatTurn = { role: "user"; text: string; images: string[] } | { role: "assistant"; text: string }
  | { role: "reply"; reply: Reply } | { role: "result"; call: ToolCall; text: string; failed: boolean };
type ModelRequest = { system: string; turns: ChatTurn[]; tools: ToolSpec[]; webSearch: boolean; signal: AbortSignal };
type ModelEvent = { type: "delta"; text: string } | { type: "search"; query: string | null; url: string | null }
  | { type: "source"; source: WebSource } | { type: "done"; reply: Reply; usage: Usage };
```

- [ ] **Step 1:** 写失败的测试（假网络，检查真正发出的请求体）：
  - `system` 为空时，请求里没有任何设定文字，也没有 `developer`/`system` 消息。
  - 请求含 `text.verbosity: "high"`、`reasoning.effort: "medium"`、`store: false`；`webSearch` 为真时 `tools` 含 `{ type: "web_search" }`，为假时没有。
  - 模型要工具时，`done.reply.calls` 有名字和参数；下一轮把 `reply` 和 `result` 交回后，请求体里有原来的 `function_call` 和对应的 `function_call_output`。
  - `web_search_call` 变成 `search` 事件；`response.output_text.annotation.added` 里的 `url_citation` 变成 `source`，不是 http(s) 的丢掉。
  - 180 秒内服务没有发来任何内容才算超时；一直有内容时，总时长超过 180 秒也不断开（测试里用 `answerTimeoutMs: 50`）。
  - 用其他服务时不加 `web_search`，也不加 `verbosity`。
- [ ] **Step 2:** 运行 `npx vitest run tests/pi.test.ts`，Expected: FAIL。
- [ ] **Step 3:** 实现。用 `onPayload` 加联网和详细程度，用 `onProviderStreamEvent` 取搜索和来源；外部数据都先过 Zod。`StudyService` 暂时传 `tools: [], webSearch: false`，行为不变。
- [ ] **Step 4:** 运行全部测试，Expected: PASS；提交 `feat(tutor): let the model call tools and search the web`

参考：`git show spike/agent-env:app/spikes/agent-trial.ts` 的 `onPayload` 和 `SearchCall`。只看写法，不合并那个分支。

---

### Task 4: 工具

**Files:**
- Create: `app/server/tutor/tools.ts`
- Test: `app/tests/tools.test.ts`

**Interfaces:**
- Consumes: `Workspace`、`Step`、`FileRef`、`ToolSpec`
- Produces:

```ts
type Environment = {
  book: Book; sections: Section[]; viewing: { section: string; page: number | null };
  blocks: (first: number, last: number) => Block[];
  workspace: Workspace;
  /** Left out for a side question. */
  history?: () => { title: string; kind: ThreadKind; messages: { role: "user" | "assistant"; text: string }[] }[];
};
type ToolResult = { text: string; failed: boolean; step: Step | null; file: FileRef | null };
toolbox(environment: Environment): { specs: ToolSpec[]; run(call: ToolCall): ToolResult }
```

- 工具名：`list_contents`、`read_pages`、`search_book`、`search_history`、`read_history`、`list_files`、`read_file`、`write_file`。界面上的“查学习记录”对应 `search_history`（词可以留空，此时列出全部对话）和 `read_history`。

- [ ] **Step 1:** 写失败的测试：
  - `list_contents`：书名、总页数、有文字的页（`1-3, 7`）、每节页码、正在看的节和页。
  - `read_pages`：每页以 `[p.159]` 开头；公式带 `$$`；`margin` 不出现；没解析的页写明 `no text: this page has not been parsed`；`to < from` 或超出总页数时 `failed: true` 并说明原因。
  - `search_book`：不分大小写，多个词要同时出现在一段里；最多给 40 段，并说明一共找到多少。
  - `search_history` / `read_history`：能找到以前侧问里的话；`c9` 不存在时失败；没有给 `history` 时这两个工具都不在 `specs` 里。
  - `write_file` 返回 `file`；写到外面时 `failed: true`，文字里有原因；`write_file` 的说明写明用 `![标题](文件名)` 放进回答，并且网页要自成一个文件、不能联网。
  - 参数不合契约、工具名不存在：`failed: true`，不抛出；`step` 为 `null`。
  - 磁盘写入失败这类非预期错误：给 AI 的文字是固定的一句，不含本机路径。
- [ ] **Step 2:** 运行 `npx vitest run tests/tools.test.ts`，Expected: FAIL；实现后 PASS。每个工具是一个 Zod 参数加一个函数，JSON Schema 由 `z.toJSONSchema` 生成。
- [ ] **Step 3:** 提交 `feat(tutor): tools for the book, earlier conversations and the workspace`

---

### Task 5: 循环，接进学习服务

**Files:**
- Create: `app/server/tutor/converse.ts`、`request.ts`、`markers.ts`
- Modify: `app/server/study/service.ts`、`app/server/main.ts`、`app/tests/fixtures/study.ts`、`app/tests/study.test.ts`
- Delete: `app/server/tutor/context.ts`、`prompts.ts`、`citations.ts`、`app/tests/context.test.ts`（仍然成立的断言移到新测试）
- Test: `app/tests/converse.test.ts`、`request.test.ts`、`markers.test.ts`

**Interfaces:**
- Produces:

```ts
type Progress = { type: "delta"; text: string } | { type: "step"; step: Step } | { type: "source"; source: WebSource }
  | { type: "file"; file: FileRef } | { type: "usage"; usage: Usage };   // usage 是到目前为止的合计
converse(input: { models: Pick<ModelClient, "stream">; tools: ReturnType<typeof toolbox>; system: string; turns: ChatTurn[];
  webSearch: boolean; signal: AbortSignal; limits?: Partial<typeof LIMITS> }): AsyncGenerator<Progress>
LIMITS = { rounds: 40, ms: 600_000, resultChars: 60_000, totalChars: 300_000 }

buildTurns(input: { origin: { picked: Picked } | { quote: string } | null; history: PastTurn[]; question: PastTurn; maxHistoryChars?: number }): ChatTurn[]
stripMarkers(text: string): string
splitUnfinished(text: string): [settled: string, open: string]
```

- [ ] **Step 1:** 写失败的循环测试（假模型）：
  - 要工具 → 得到结果 → 写出回答；第二轮请求含第一轮的 `reply` 和 `result`；两轮文字之间隔一个空行。
  - 同一轮要两个工具时，按模型给的顺序执行，两个结果都交回。
  - 工具失败时，原因交回模型，循环继续。
  - 第 40 轮仍要工具：抛 `too_many_rounds`，之前的文字和步骤都已给出。超过总时长：抛 `model_timeout`。停止：抛 `stopped`，不再执行后面的工具。
  - 单次结果超过上限时截断并写明；合计超过上限后，工具不再执行，返回“用现有内容回答”的提示。
  - 每轮用量累加。
- [ ] **Step 2:** 写失败的内容测试：
  - 主对话、设定为空时，`system` 为空字符串，`turns` 只有问答和选中内容，逐字断言整个请求。
  - 历史超过 120,000 字时从最早的一问一答开始去掉，剩下的第一条一定是提问；当前问题和选中内容不去掉。
  - 只发最近一次选中的原图；选中内容里的 `</selection>` 不能关掉标签。
- [ ] **Step 3:** 写失败的标记测试：`"见表\uE200cite\uE202turn0search1\uE201。"`、`"见表 citeturn411353view1。"` 都变成 `"见表。"`；普通单词 `cite`、`excited` 不变；把带标记的回答在每个位置切成两段依次送入，显示过的文字从不收回，最后结果相同。
- [ ] **Step 4:** 运行三个文件，Expected: FAIL；实现后 PASS。
- [ ] **Step 5:** 改 `study.test.ts`，先看它们失败：
  - 主对话请求的 `system` 等于这本书的设定；改了设定后下一问生效。侧问的 `system` 为空，请求里没有主对话的任何文字，`tools` 里没有两个查记录的工具。
  - 步骤、来源、文件、用量随回答保存，重启后还在；翻书途中停止时，已写的文字和步骤都在。
  - 回答里提到工作区已有的文件时，`files` 含它当时的版本；之后文件被改写，旧回答的版本不变。
  - AI 翻书后写的回答，日志有轮数和工具次数，没有正文、搜索词和文件名。
  - 原有的停止、重试、排队、保存、断线测试继续通过，断言不改。
- [ ] **Step 6:** 实现，删除旧文件（先 `grep` 确认没有别的调用者）。步骤、来源、文件变化时发整条 `message` 事件，文字仍发增量。每次提问重新读取设定。
- [ ] **Step 7:** 运行全部测试、typecheck、lint，Expected: 全部成功；提交 `feat(study): answer through a loop of tools instead of a fixed prompt`

---

### Task 6: 主对话界面

**Files:**
- Create: `app/web/BookSettings.tsx`、`app/web/Steps.tsx`
- Modify: `app/web/Chat.tsx`、`Conversation.tsx`、`Markdown.tsx`、`Workspace.tsx`、`api.ts`、样式、`app/server/http/threads.ts`
- Test: `app/tests/chat.test.tsx`、`app/tests/http-threads.test.ts`

**Interfaces:**
- Produces（接口）：`GET /api/books/:id/setting` → `BookSetting & { folder: string }`；`PUT /api/books/:id/setting`，内容为 `BookSetting`，成功返回 204
- Produces（前端）：`Markdown({ text, files }: { text: string; files: FileRef[] })`；`api.setting(bookId)`、`api.saveSetting(bookId, setting)`、`api.versionUrl(file)`；`api.ask(threadId, text, selection, page)`

- [ ] **Step 1:** 写失败的测试：
  - “开始讲这一节”“继续讲”不再出现；空对话只提示可以直接提问、可以在“设定”里写要求和范围。
  - “设定”打开面板，显示当前文字、联网开关和工作区文件夹；清空后保存，发出 `{ text: "", … }`；保存失败时文字还在并说明原因。
  - 步骤显示为中文：“翻了第 159–160 页”“搜了网页：ARP”“写了文件 arp.html”，失败的写明“没成功”；点页码跳到那一页；回答还没有文字时步骤已经可见。
  - 来源显示为链接，`rel` 含 `noopener noreferrer`；用量显示“约 1.4 万 token”，不足一万时显示“约 9,800 token”；没有用量时不显示。
  - `![过程](arp.html)`、`[打开](sandbox:/mnt/data/arp.html)` 指向 `files` 里的固定版本，在新标签页打开；`files` 里没有时只显示文字；其他外部图片仍不加载。
  - 旧回答的“出处 第 N 页”照常显示。提问时带上阅读器当前页。
- [ ] **Step 2:** 运行两个文件，Expected: FAIL；实现后 PASS。用 remark 插件改写链接节点，不用文字替换。用其他模型服务时，开关旁注明联网只在 ChatGPT 下可用。
- [ ] **Step 3:** `npm run build` 成功；提交 `feat(web): settings per book, visible steps, sources and usage`

---

### Task 7: 用完即关的侧问

**Files:**
- Modify: `app/web/SideChat.tsx`、`Chat.tsx`、`api.ts`、`app/server/http/threads.ts`、`app/server/study/service.ts`、`app/shared/contracts.ts`、样式
- Test: `app/tests/chat.test.tsx`、`app/tests/http-threads.test.ts`、`app/tests/study.test.ts`

**Interfaces:**
- `GET /api/sections/:id/threads` 改为只返回 `{ main }`；删除 `SideSummary`、`listSides`。

- [ ] **Step 1:** 写失败的测试：
  - 侧问浮在主对话上面，主对话仍露出一部分，滚动位置不变；主对话正在回答时也能打开。
  - 窗口里能连续追问；关闭时先停止正在写的回答，窗口立即消失；停止失败也照样关闭。
  - 页面上没有“侧问记录”或重新打开的入口。
  - 关闭后，数据库里仍有问题、已写的回答和起点；主对话下一问的请求里没有侧问内容，但 `search_history` 找得到它。
  - 按 Esc 关闭；关闭后焦点回到主对话的输入框。
- [ ] **Step 2:** 运行，Expected: FAIL；实现后 PASS，删除列表相关代码和样式。
- [ ] **Step 3:** 提交 `feat(web): side questions in a fresh window that is gone when closed`

---

### Task 8: 文档、整体检查和试用

**Files:**
- Modify: `docs/superpowers/specs/2026-12-24-wl-v1-design.md`（在被替换的条目旁注明看新设计）、`docs/superpowers/plans/2026-12-24-wl-v1.md`（注明 Task 10–12 做之前要修订）、`CLAUDE.md` 的 Goal 一段
- Test: `app/tests/free-conversation.test.ts`

- [ ] **Step 1:** 写整条流程的测试（真 HTTP、真数据库、真工作区、假模型）：写设定 → 提问 → 翻书 → 联网 → 写网页 → 回答 → 侧问 → 关闭 → 重启 → 接着问。断言每次请求里除约定的内容外没有别的文字。
- [ ] **Step 2:** 依次运行（本机只有 2 核，不同时跑）：typecheck 和 lint；`npm test`；`npm run build`；Python 测试分两半并行。Expected: 全部成功。
- [ ] **Step 3:** 用假的 ChatGPT 服务在真浏览器里走一遍并截图检查：设定面板、步骤、侧问、文件链接；确认 AI 写的网页读不到 `/api/books`，也发不出请求。
- [ ] **Step 4:** 提交 `docs: point the original design to the free conversation`，推送，等 Linux 和 Windows 的 CI 通过。
- [ ] **Step 5:** Codex 审查，用新设计作 `--spec`，接着分支上已有的第 1 轮做第 2 轮，附 `--dispositions`。F-4 书面不采纳：显示出来的引文本来就和原始 Markdown 不同。

**里程碑 B1：** 所有者在 Windows 上试用：写设定问一节，看 AI 翻书和联网；清空设定再问同一个问题；开侧问、追问、关掉；重启后接着聊。通过后再开 PR，由所有者批准。

## 需求对照

| 设计 | Task |
|---|---|
| §3 设定、详细程度、联网开关 | 1、3、5、6 |
| §4 工具、步骤可见、工作区、边界 | 2、3、4、5、6 |
| §5 主对话、历史、用量 | 5、6 |
| §6 侧问 | 5、7 |
| §7 来源、内部标记、文件写法、固定版本 | 2、3、5、6（图解和嵌入在 B2、B3） |
| §9 已有数据 | 1、6 |
| §12 测试 | 每个 Task；整条流程在 8 |
