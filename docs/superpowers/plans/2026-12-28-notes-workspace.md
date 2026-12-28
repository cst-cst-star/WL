# C1 笔记工作区 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 每本书有一个笔记工作区：侧边栏里有多个笔记页，你自己写、AI 用工具写，改的是同一份文件；能把选中的内容记到指定位置，能看 AI 的改动并撤销。

**Architecture:** 笔记页就是工作区 `notes/` 里的 `.md` 文件。你的保存和 AI 的写入都带着“读到的版本”，对不上就拒绝（乐观并发）。服务端的 `NotesService` 管笔记页，AI 仍只经过工作区工具；界面每 2 秒核对一次各页的版本，变了就把差异并进编辑器。

**Tech Stack:** 新增 CodeMirror 6（MIT，都没有安装脚本，版本写死）：`@codemirror/state` 6.7.6、`view` 6.44.5、`language` 6.13.1、`lang-markdown` 6.5.3、`commands` 6.11.2、`merge` 6.13.0，以及它们已经带来的 `@lezer/highlight`。

**Spec:** `docs/superpowers/specs/2026-12-28-notes-workspace-design.md`

**范围：** 只做 C1，分支 `feat/notes`。笔记文件夹（设计第 5 节、页上的关系标识）是 C2，另写计划；侧问不动。

## 选择和理由

| 决定 | 理由 | 没选的 |
|---|---|---|
| 界面每 2 秒核对版本 | 一个办法就覆盖了 AI 在任何一节、任何侧问里的写入，以及你在 WL 外面改文件 | 服务端推送：更快，但浏览器对一个地址只开 6 条连接，每个标签页已用 1–2 条，开几个标签页就会卡住 |
| 自动保存不留旧版本，只在 AI 改动前后、有冲突和删除时留 | 每停笔 1 秒就存一次，全留会很快堆出上千份 | 每次都留 |
| 插入位置就是编辑器的光标 | 编辑器失去焦点后光标仍在，前面加字时会自动后移，不用另记一份位置 | 另存一个位置：两份状态要保持一致 |
| “看改动”上下排，不左右并排 | 侧边栏窄，左右两份会挤得看不清。设计写的是“并排标出”，请审阅时确认 | 左右并排 |
| 换行和 BOM 由 `shared/text-format.ts` 处理，两边共用 | CodeMirror 会把 CRLF 统一成 LF；AI 给的原文是 LF，在 CRLF 文件里会找不到 | 只在界面处理：AI 改一处仍会失败 |

## Global Constraints

- AI 的工具只有工作区；不能删除、改名笔记页。`notes/` 以外的工作区文件，行为不变。
- 发给模型的文字只有工具说明变化，不出现“笔记该怎么写”的要求。
- 单个文件最大 2 MB，只接受 UTF-8；没编辑过的内容逐字节不变。
- 停笔 1 秒自动保存；窗口窄于 1100 像素时笔记盖在对话上。
- 任何一方的字都不能无声消失：写入前核对版本，被替换的内容先存旧版本。
- 笔记内容不受信任，预览只用 `Markdown.tsx`；不放宽 WL 的 CSP。
- 从地址里来的书号先经过 `library.getBook`，再交给 `workspaces.of`。
- 数据库只在末尾追加迁移（现在是版本 7）。
- 自动测试不联网。界面和报错用中文；代码、注释、提交信息、工具说明用英文；提交不加 Claude 署名。
- 计划外的决定从 `R-61` 起编号，记在设计的 Decision log 里，和代码同一个提交。

## Review Focus

1. 用中文输入法打字、还没选字时 AI 的改动到了：不打断输入，选完字再并进来。（Task 3）
2. AI 只读了长笔记的第一段就想整篇重写：拒绝，否则后面的内容会丢。（Task 2）
3. 打字时 WL 停了又启动：文字一直在，恢复后点重试能存上。（Task 3）
4. 从 Windows 记事本来的笔记（CRLF、带 BOM）：AI 改一处能成功，其余字节不变。（Task 1、2）
5. 收起再打开侧边栏：教材的位置、主对话里打了一半的问题、正在运行的 demo 都还在。（Task 3）

## 文件结构

| 文件 | 变化 | 职责 |
|---|---|---|
| `app/shared/notes.ts` | 新 | 页名和工作区文件名互换；判断一个文件是不是笔记 |
| `app/shared/text-format.ts` | 新 | 拆出并还原 BOM 和换行 |
| `app/shared/contracts.ts` | 改 | `NoteInfo`、`Note`、`SaveNote`、`NoteChange`；`Step` 和 `Question` 各加一项 |
| `app/server/adapters/workspace.ts` | 改 | 当前版本、不留旧版本的保存、改名、删除 |
| `app/server/notes/service.ts` | 新 | 笔记页的规则：核对版本、冲突、撤销 |
| `app/server/http/notes.ts` | 新 | 接口 |
| `app/server/tutor/tools.ts` | 改 | `edit_file`、先读后改、标明打开的页 |
| `app/server/study/`、`app/server/db.ts` | 改 | 记下提问时打开的页 |
| `app/web/notes/open-page.ts` | 新 | 一页的保存、核对、冲突；不含 React |
| `app/web/notes/editor.ts` | 新 | CodeMirror 的设置、并入差异、插入位置；不含 React |
| `app/web/notes/passage.ts` | 新 | 选中的内容和出处变成 Markdown |
| `app/web/notes/Notes.tsx` | 新 | 侧边栏：标签、全部、编辑和预览 |
| `app/web/notes/Difference.tsx` | 新 | 看改动 |
| `app/web/Workspace.tsx`、`Chat.tsx`、`Conversation.tsx`、`SideChat.tsx`、`SelectionCard.tsx`、`Steps.tsx` | 改 | 第三栏、“记到笔记”、“看改动”“撤销” |

```
你打字 → 停 1 秒 → PUT（带版本）┐
                                ├→ 版本对得上？─ 是 → 写入 notes/ARP.md → 新版本
AI：read_file → edit_file ──────┘              └ 否 → 你：两份让你选；AI：重新读
                                                      （两边的内容都已留底）
界面每 2 秒核对版本 → 变了 → 没有未保存的字：并入差异；有：等保存时按冲突处理
```

---

### Task 1: 笔记页和接口

**Files:**
- Create: `app/shared/notes.ts`、`app/shared/text-format.ts`、`app/server/notes/service.ts`、`app/server/http/notes.ts`
- Modify: `app/shared/contracts.ts`、`app/server/adapters/workspace.ts`、`app/server/http/app.ts`、`app/server/http/respond.ts`、`app/server/main.ts`
- Test: `app/tests/text-format.test.ts`、`app/tests/notes.test.ts`、`app/tests/http-notes.test.ts`（新）、`app/tests/workspace-files.test.ts`

**Interfaces:**
- Produces：

```ts
// shared/notes.ts
isNote(file: string): boolean                 // notes/ 下的 .md；认 "./"、"\" 和大小写
noteFile(page: string): string                // "网络/ARP" → "notes/网络/ARP.md"
notePage(file: string): string                // 反过来
// shared/text-format.ts
type TextFormat = { bom: boolean; eol: "\n" | "\r\n" | "mixed" }
splitFormat(text: string): { body: string; format: TextFormat }   // mixed 时 body 保留 \r
joinFormat(body: string, format: TextFormat): string
// contracts.ts
NoteInfo = { name: string; version: string }                      // name 是页名
Note = NoteInfo & { text: string; files: FileRef[] }              // files 供预览
SaveNote = { text: string; base: string | null }                  // null：新建
NoteChange = { before: string | null; after: string }             // before null：这次新建的
// workspace.ts，Workspace 新增
current(name: string): { name: string; version: string; text: string } | null   // text 含 BOM
save(name: string, content: string): string   // 返回版本，不留旧版本
keep(content: string): string                 // 只留旧版本
rename(from: string, to: string): void
remove(name: string): void
// notes/service.ts
class NotesService {
  constructor(deps: { library: Pick<LibraryStore, "getBook">; workspaces: Pick<Workspaces, "of" | "version"> })
  list(bookId): NoteInfo[]   read(bookId, page): Note   save(bookId, page, SaveNote): Note
  rename(bookId, page, to): NoteInfo   remove(bookId, page): void   undo(bookId, page, NoteChange): void
}
```

| 接口 | 作用 |
|---|---|
| `GET /api/books/:id/notes` | 全部页和版本 |
| `GET`、`PUT`、`DELETE /api/books/:id/notes/:name` | 读、存、删 |
| `POST /api/books/:id/notes/:name/rename`，`{ to }` | 改名 |
| `POST /api/books/:id/notes/:name/undo`，`NoteChange` | 撤销 |

- [ ] **Step 1:** 写失败的测试：
  - `text-format.test.ts`：LF、CRLF、带 BOM 的 CRLF、混合换行、单独的 `\r`、空文字、没有结尾换行，`joinFormat(splitFormat(x))` 都等于 `x`；全是 CRLF 时 `body` 里没有 `\r`。
  - `a page is saved only over the version it was read as`：版本对得上则写入并返回新版本；对不上抛 `note_changed`，文件不变，而且提交的文字能用 `workspaces.version` 取回。
  - `a new page never replaces one that is there`：`base: null` 而文件已存在，抛 `note_exists`；大小写不同、在 Windows 上是同一个文件的，也算已存在。
  - `saving by the learner leaves no old versions behind`：连续保存 20 次，旧版本文件夹里没有新文件。
  - `a page can be renamed and removed`：改成已有的名字抛 `note_exists`；只改大小写可以；删除前的内容能取回。
  - `undoing brings back the page as it was`：恢复 `before`；`before: null` 则删除；当前版本不是 `after` 时抛 `note_changed`，文件不变。
  - `a page name that cannot be a file name is explained`：`a:b`、`..`、`CON`、`x.`、空名，抛 `bad_note_name`，说明里不出现 `arp.html`。
  - `http-notes.test.ts`：各接口的正常结果；`note_changed`、`note_exists` 是 409，`note_missing` 和不存在的书是 404；页名“网络/ARP”可用；书号写成 `..` 时不碰文件系统。
- [ ] **Step 2:** 运行这四个文件，Expected: FAIL。
- [ ] **Step 3:** 实现。`current` 用保留 BOM 的解码；`Note.files` 用 `filesIn(text)` 加 `freeze`；大小写相同与否用列出的文件名比较，不依赖操作系统。
- [ ] **Step 4:** 全部检查，互不依赖的同时跑：`npx vitest run --shard=1/2` 和 `--shard=2/2`；然后 `npm run typecheck` 和 `npm run lint`。Expected: 全部成功。
- [ ] **Step 5:** 提交 `feat(notes): keep pages of notes in the workspace of a book`，同一提交里把“选择和理由”表记为 `R-60`。

---

### Task 2: AI 看笔记和改笔记

**Files:**
- Modify: `app/server/tutor/tools.ts`、`app/server/study/service.ts`、`app/server/study/store.ts`、`app/server/db.ts`、`app/shared/contracts.ts`
- Test: `app/tests/tools.test.ts`、`app/tests/study.test.ts`、`app/tests/study-store.test.ts`、`app/tests/free-conversation.test.ts`

**Interfaces:**
- Consumes：Task 1 的 `isNote`、`splitFormat`、`joinFormat`、`NoteChange`、`Workspace.current` 和 `freeze`。
- Produces：
  - 工具 `edit_file({ name, old_text, new_text })`；
  - `Step` 的 `write` 多一个可选的 `change: NoteChange`，只有成功改了笔记时才有；
  - `Environment.viewing` 多一个 `note: string | null`；`Question` 多一个 `note: string | null`，默认 `null`；`messages` 表多一列 `open_note TEXT`（版本 8）。

- [ ] **Step 1:** 写失败的测试：
  - `one place of a file is changed`：`old_text` 正好出现一次则替换；没有、出现两次、为空都失败，说明原因，文件不变；`new_text` 含 `$&` 时原样写入。
  - `a note from Windows keeps its line ends`：CRLF 带 BOM 的笔记，AI 给的 `old_text` 用 `\n` 跨两行也能找到；改完后其余字节不变。`write_file` 重写它时保留原来的 BOM 和换行。
  - `a note has to be read before it is changed`：没读过时，`write_file` 和 `edit_file` 都失败；读过后成功；读过后你又存了一次，失败；自己改过后接着改，成功；新建不用先读；`notes/` 以外的文件不用先读。`.\\notes\\ARP.md` 这种写法也算笔记。
  - `a long note has to be read to its end before it is written anew`：只读了 `part` 1 时 `write_file` 失败，`edit_file` 可以；读完全部部分后都可以。
  - `a change of a note can be traced`：步骤带 `change`，两个版本的内容都能取回；新建时 `before` 是 `null`；普通文件的步骤没有 `change`。
  - `the open note is marked`：`list_files` 里打开的那页有 `open beside the conversation`。
  - `study-store`：版本 7 的数据库升级后，对话还在，`open_note` 是空；重试回答时仍知道当时打开的页。
  - `free-conversation`：打开笔记提问时，发给模型的文字仍只有设定和问题。
- [ ] **Step 2:** 运行这四个文件，Expected: FAIL。
- [ ] **Step 3:** 实现：
  - `toolbox` 里每次提问记一份“读过的笔记：版本和读过的部分”；核对和写入在同一段同步代码里，中间不会插进别的保存。
  - `define` 的 `work` 可以返回 `string` 或 `{ text, change }`，`change` 并进步骤。
  - `list_files` 的说明加：`notes/ holds the learner's notes, Markdown pages they read and edit beside the conversation.`
  - `write_file` 的说明加：`An existing page in notes/ has to be read first, to its end.`
  - `edit_file` 的说明：`Replaces one passage of a text file in your workspace and leaves the rest as it is. old_text must occur exactly once. A page in notes/ has to be read first.`
- [ ] **Step 4:** 同 Task 1 Step 4，Expected: 全部成功。
- [ ] **Step 5:** 提交 `feat(tutor): let the AI change notes it has read`，然后中期审查：`.venv/bin/python -m tools.judge review --spec docs/superpowers/specs/2026-12-28-notes-workspace-design.md --base main --checkpoint mid`。

---

### Task 3: 笔记侧边栏

**Files:**
- Create: `app/web/notes/open-page.ts`、`editor.ts`、`Notes.tsx`
- Modify: `app/package.json`、`app/package-lock.json`、`app/web/api.ts`、`app/web/Workspace.tsx`、`app/web/Chat.tsx`、`app/web/SideChat.tsx`、`app/web/style.css`
- Test: `app/tests/open-page.test.ts`、`app/tests/note-editor.test.ts`、`app/tests/notes-panel.test.tsx`（新）、`app/tests/workspace.test.tsx`

**Interfaces:**
- Consumes：Task 1 的接口、`splitFormat`、`joinFormat`。
- Produces：

```ts
// api.ts
notes(bookId)  note(bookId, name)  saveNote(bookId, name, SaveNote)  renameNote(bookId, name, to)
removeNote(bookId, name)  undoNote(bookId, name, NoteChange)
// open-page.ts
type PageState = { status: "saved" | "waiting" | "saving" | "failed" | "conflict"; problem: string | null; theirs: Note | null }
class OpenPage {
  constructor(api: Pick<Api, "note" | "saveNote">, bookId: string, note: Note, onState: (state: PageState) => void, onText: (text: string) => void)
  edited(text: string): void                  // 1 秒后保存
  flush(): Promise<void>                      // 立刻保存；同时只有一个保存在进行
  seen(version: string | null): Promise<void> // 核对到的版本；null 是文件没了
  choose(which: "mine" | "theirs"): Promise<void>
}
// editor.ts
noteState(text: string, onChange: (text: string) => void): EditorState
mergeIn(view: EditorView, text: string): void // 只改不同的部分，不进撤销记录
// Notes.tsx
type NotesHandle = { current(): string | null }
Notes(props: { api: Api; bookId: string; onOpenChange: (page: string | null) => void })
```

- [ ] **Step 1:** 装依赖：`npm install --save-exact --ignore-scripts`，版本见 Tech Stack。
- [ ] **Step 2:** 写失败的测试。`open-page.test.ts` 用假计时器：
  - `typing is saved once it pauses for a second`；`only one save runs at a time, and what was typed meanwhile follows`。
  - `a page that could not be saved keeps its words and can be tried again`：断网后状态是 `failed`，`flush` 再试成功。
  - `a change from elsewhere comes in when nothing is unsaved`：`seen` 新版本后 `onText` 收到新内容。
  - `a change from elsewhere never replaces unsaved words`：保存得到 `note_changed` 后状态是 `conflict`，`theirs` 是最新内容；选 `mine` 时用对方的版本作 `base` 保存，选 `theirs` 时 `onText` 收到对方的内容；没选之前不再自动保存。文件没了时，选 `mine` 会重新建出来。
  - `a page with a BOM and Windows line ends is saved byte for byte but for the change`。

  `note-editor.test.ts`：
  - `merging keeps the cursor at its place`：光标前加字后，光标仍在原来的字旁边；`undo` 不会撤掉并进来的内容。
  - `what arrives during composition waits`：`view.composing` 为真时不改文字，结束后并入。

  `notes-panel.test.tsx`：
  - 新建、切换、关闭标签、改名；删除先确认；页名不合法时显示原因，输入框里的字还在。
  - 每 2 秒核对，网页不可见时不核对；一页被删掉而没有未保存的字时，标签关闭。
  - 预览显示公式；保存后预览用新的 `files`。
  - 冲突时显示“这一页刚被改过”和两份内容，按钮是“留我的”“用另一份”。
  - 还有没存上的字时，`beforeunload` 会提醒。
  - 记住打开的标签；记住的页已不存在时跳过。

  `workspace.test.tsx`：
  - `opening and closing the notes leaves the book and the conversation as they are`：`Reader` 和问题输入框是同一个元素，打了一半的字还在。
  - 提问时带上打开的页，侧边栏收起时是 `null`。
- [ ] **Step 3:** 运行这四个文件，Expected: FAIL。
- [ ] **Step 4:** 实现：
  - 第三栏用现有的 `Split` 套一层，右边可以是 `null`，左边的元素位置不变，所以不会重新挂载；宽度各记各的。
  - 每个打开的页保留自己的 `EditorState`，切换标签后光标和撤销记录还在。
  - 只有混合换行的文件设 `lineSeparator` 为 `\n`；其余用默认值，这样从 Windows 粘贴的 `\r\n` 不会留下 `\r`。
  - `mergeIn` 用 `@codemirror/merge` 的 `diff` 求差异。
  - 窄窗口用 CSS 的 `@media (max-width: 1099px)` 处理。
- [ ] **Step 5:** 同 Task 1 Step 4，再加 `npm run build`。Expected: 全部成功。
- [ ] **Step 6:** 提交 `feat(web): write notes beside the conversation`

---

### Task 4: 记到笔记

**Files:**
- Create: `app/web/notes/passage.ts`
- Modify: `app/web/notes/editor.ts`、`Notes.tsx`、`app/web/Workspace.tsx`、`Chat.tsx`、`SideChat.tsx`、`SelectionCard.tsx`、`style.css`
- Test: `app/tests/passage.test.ts`（新）、`app/tests/note-editor.test.ts`、`app/tests/notes-panel.test.tsx`、`app/tests/chat.test.tsx`

**Interfaces:**
- Consumes：Task 3 的 `NotesHandle`、`noteState`。
- Produces：

```ts
// passage.ts
type Source = { kind: "book"; title: string; page: number } | { kind: "answer"; section: string; date: string } | { kind: "note"; page: string }
passageOf(text: string, source: Source): string
pageNameFor(section: string): string          // 节名里不能作文件名的字符换成 "-"
// editor.ts
placeFor(state: EditorState): number          // 插入点：光标所在那一段的后面
insertPassage(view: EditorView, passage: string): void
// Notes.tsx，NotesHandle 新增
record(passage: string, fallbackPage: string): Promise<void>
```

- [ ] **Step 1:** 写失败的测试：
  - `passageOf` 的结果逐字比较：多行每行都有 `> `，空行是 `>`，最后一行是 `> （《计算机网络》第 159 页）`、`> （AI 回答，4.2 寻址方式，2026-12-28）` 或 `> （笔记：ARP）`。日期是记下来的那天，因为消息没有保存时间。
  - `placeFor`：光标在段落中间 → 段落末尾；在代码块、表格、引用里 → 整块之后；在列表的一项里 → 这一项之后；在空行 → 该行；从没点过 → 文末。
  - `insertPassage`：前后各有一个空行，不多加；光标移到新内容后面，连记两段先后排好；`undo` 一次撤回一段。
  - `the place is marked while the learner is elsewhere`：编辑器失去焦点且点过位置时，显示“记到这里”；AI 在前面加字后，标记仍在原来那段后面。
  - 面板：侧边栏收着时会打开；正在预览时切到编辑；没有打开的页时，打开或新建与节同名的页。
  - 笔记里选中文字时有“记到另一页”，列出其他页，选后打开那一页并插入。
  - `chat.test.tsx`：选中教材和回答后都有“记到笔记”，点后选中取消；只有截图没有文字时按钮不可用，并说明“这里没有识别出文字”；侧问的回答里选中文字后，侧问窗口里出现“记到笔记”，主对话的选中内容不变。
- [ ] **Step 2:** 运行这四个文件，Expected: FAIL。
- [ ] **Step 3:** 实现。块的范围从 `lang-markdown`（GFM）的语法树取；标记用 CodeMirror 的 widget，不写进文字。
- [ ] **Step 4:** 同 Task 3 Step 5，Expected: 全部成功。
- [ ] **Step 5:** 提交 `feat(web): put a marked passage and its source where the learner wants it`

---

### Task 5: 看改动和撤销

**Files:**
- Create: `app/web/notes/Difference.tsx`、`app/web/notes/changes.ts`
- Modify: `app/web/Steps.tsx`、`Conversation.tsx`、`notes/Notes.tsx`、`Workspace.tsx`、`Chat.tsx`、`SideChat.tsx`、`style.css`
- Test: `app/tests/note-changes.test.tsx`（新）、`app/tests/chat.test.tsx`

**Interfaces:**
- Consumes：`Step` 的 `change`（Task 2）、`undoNote`（Task 3）、`versionUrl`。
- Produces：

```ts
// changes.ts
type Changed = { page: string; before: string | null; after: string }
changesOf(steps: Step[]): Changed[]           // 首尾相接的合并
stateOf(change: Changed, now: NoteInfo[]): "undoable" | "undone" | "changed_since"
// Difference.tsx
Difference(props: { change: Changed; onClose: () => void })
```

- [ ] **Step 1:** 写失败的测试：
  - `changesOf`：同一页 a→b、b→c 合并成 a→c；中间你改过（a→b、x→c）分成两条；两页各一条；失败的步骤不算。
  - `stateOf`：当前版本等于 `after` 是 `undoable`；等于 `before`，或 `before` 是 `null` 而页不存在，是 `undone`；其余是 `changed_since`。
  - 回答里显示“改了笔记 ARP”或“新建了笔记 ARP”，带“看改动”和“撤销”；回答还在写时不能撤销。
  - 撤销后显示“已撤销”；`changed_since` 时没有“撤销”，改为“看改之前的内容”，显示的是 `before` 的全文，可以选中复制。
  - 点“撤销”时那一页还有没保存的字：先保存，于是变成 `changed_since`，不会丢字。
  - “看改动”在侧边栏里显示删掉和加上的字，HTML 按文字显示；旧版本取不到时说明原因。
- [ ] **Step 2:** 运行这两个文件，Expected: FAIL。
- [ ] **Step 3:** 实现。`Difference` 用 `unifiedMergeView`，只读，不带接受和拒绝按钮。
- [ ] **Step 4:** 同 Task 3 Step 5，Expected: 全部成功。
- [ ] **Step 5:** 提交 `feat(web): show and undo what the AI changed in a note`

---

### Task 6: 文档、真浏览器检查、审查和试用

**Files:**
- Modify: `CLAUDE.md`、`docs/superpowers/specs/2026-12-24-wl-v1-design.md`、`docs/superpowers/plans/2026-12-24-wl-v1.md`、`docs/superpowers/specs/2026-12-28-notes-workspace-design.md`

- [ ] **Step 1:** `CLAUDE.md` 的 Goal 里，`notes are organised automatically and written to Obsidian` 改为 `notes are Markdown pages the learner and the AI both write, and the learner decides which of them go to a notes folder such as Obsidian's`。旧设计第 4.3 节和旧计划 Task 10–12 开头注明已被代替。
- [ ] **Step 2:** 用假的模型启动真的 WL，在 Chromium 和 Firefox 里并行走一遍并截图：写字、自动保存、切换标签、预览、三种“记到笔记”、AI 改笔记、看改动、撤销、冲突、窄窗口、拖动宽度。每一步都有超时。
- [ ] **Step 3:** 同一次运行里检查：控制台没有 CSP 报错；含 `<img onerror>` 和外部图片的笔记，预览和“看改动”时没有对外请求；CRLF 带 BOM 的文件改一个字后，用字节比较。
- [ ] **Step 4:** 提交 `docs: record how notes behave in real browsers`，推送，等 Linux 和 Windows 的 CI 通过。
- [ ] **Step 5:** Codex 最终审查：同 Task 2 的命令，`--checkpoint final`。

**里程碑 C1：** 所有者在 Windows 上试用：边看教材边写一页笔记，用中文输入法；从教材、回答和侧问各记一段到指定位置；让 AI 整理这一页，看改动，撤销一次；重启 WL 后笔记还在。通过后开 PR，由所有者批准。

## 需求对照

| 设计 | Task |
|---|---|
| §2 多页、标签、侧边栏、窄窗口 | 3 |
| §2 和笔记文件夹的关系标识、§5 | C2 |
| §3 自动保存、预览、格式不变 | 1、3 |
| §3 记到笔记、指定位置 | 4 |
| §4 AI 看和写、先读后改 | 2 |
| §4 看改动、撤销、同时修改 | 1、3、5 |
| §7 出错时 | 1、3 |
| §9 测试 | 每个 Task、6 |

**已知限制：**
- AI 的改动最多晚 2 秒出现在侧边栏。
- 预览里能显示工作区的图解和 demo，但在 Obsidian 里打开同一页时，这些文件不会显示。
- 两个浏览器标签页同时编辑同一页时，后保存的一方会看到冲突提示。
