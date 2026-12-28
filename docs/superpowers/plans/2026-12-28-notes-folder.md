# C2 笔记文件夹 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 你选一页笔记写到笔记文件夹（如 Obsidian 库），或从那里选一篇拿回 WL 继续写；每一页标明两边是否一致，任何覆盖都由你决定。

**Architecture:** 新的适配器 `note-folder.ts` 是唯一碰笔记文件夹的地方。`NoteFolderService` 记住每页对应那边哪个文件、上次两边一致时的内容哈希，写入前核对，对不上就拒绝并交给你选。AI 的工具拿不到这个服务。

**Tech Stack:** 不加新依赖。对照两份内容用已有的 `@codemirror/merge`。

**Spec:** `docs/superpowers/specs/2026-12-28-notes-workspace-design.md` 第 2 节的标识表、第 5–7 节、第 9 节

**范围：** 只做 C2，分支 `feat/notes-folder`。不做自动同步、图片附件、侧问。

## 选择和理由

| 决定 | 理由 | 没选的 |
|---|---|---|
| 标识单独查：侧边栏开着时每 10 秒一次，窗口重新得到焦点和每次操作后也查 | 从 Obsidian 切回 WL 时马上更新，又不会每 2 秒去读一次可能在网盘上的文件夹 | 和页面版本一起每 2 秒查 |
| 只存“上次一致时的哈希”，状态现算 | 两边各和它比一次，就能分清是谁改了；不会有过期的状态 | 存状态；比修改时间：网盘和同步软件会改动时间 |
| 先写临时文件再改名；Windows 说文件被占用时，1 秒内重试，每次重试前重新核对 | 杀毒软件和同步软件常短暂占住文件，`graceful-fs` 也是重试 1 秒。写到一半失败时原文件不变 | 直接覆盖：断电会留下半个文件。代价：换成了新文件，“创建时间”可能会变 |
| 笔记文件夹不能和 WL 的数据文件夹互相包含 | 否则 AI 的工作区就在笔记文件夹里，“AI 碰不到”就不成立 | 只写在说明里 |
| 同一本书里，那边的一个文件只对应一页 | 两页写同一个文件会互相覆盖。另一本书可以再拿同一个文件，靠核对防覆盖 | 整个 WL 只许一页：会要求跳到另一本书 |
| 拿来时已有同名页，就叫“ARP 2” | 不打断你，之后可以改名，也不影响写回原处 | 弹框要你先起名 |
| 那边的文件不见了时，要你选“在原处重新建”或“写到别处” | 你可能是在 Obsidian 里移走了，悄悄重建会多出一份 | 直接重建 |

**查到的依据：** Obsidian 开着同一篇、又有没存的字时，外来的写入会触发它的“自动合并”，有用户因此丢过字（[论坛](https://forum.obsidian.md/t/add-a-toggle-to-disable-automatic-merging-of-changes/14874)）；网络盘上的改动它可能看不到（[论坛](https://forum.obsidian.md/t/file-changes-on-a-network-drive-made-outside-obsidian-are-not-shown/22710)）；[graceful-fs](https://github.com/isaacs/node-graceful-fs) 在 Windows 上对改名失败重试最多 1 秒。

## Global Constraints

- 只有你点按钮时才写笔记文件夹；AI 的工具、请求和提示里都没有它的路径。
- 只读写 `.md`；路径必须在文件夹内；跳过链接和任何以 `.` 开头的部分。你选的文件夹本身可以是链接（OneDrive 常见）。
- 单个文件最大 2 MB，只接受 UTF-8；两边逐字节复制，BOM 和换行不变。
- 覆盖任何一边之前，先把被覆盖的内容存进 `file-versions/`；存不了就不覆盖。
- 删除或改名 WL 的页，不动那边的文件。
- 数据库只在末尾追加迁移（现在是版本 8）。
- 日志不记路径和内容。界面和报错用中文；代码、注释、提交信息用英文；提交不加 Claude 署名。
- 计划外的决定从 `R-71` 起编号，和代码同一个提交。

## Review Focus

1. 对照两份的窗口开着时，那边又变了：点“用 WL 的覆盖”要再次被拒，并显示最新的一份。（Task 2、3）
2. 侧边栏里还有没存的字就点“写入”：先存再写；存不上就不写。（Task 3）
3. 笔记文件夹在拔掉的 U 盘或断开的网盘上：说明原因，笔记照常能写，标识不显示成“找不到了”。（Task 2、3）
4. 那边是 CRLF 带 BOM 的文件，拿来、改一个字、写回去：只有那个字变。（Task 2）
5. 几千篇笔记的库：搜索只列前 50 个并说明还有更多，不拖住 WL。（Task 1）

## 文件结构

| 文件 | 变化 | 职责 |
|---|---|---|
| `app/server/adapters/files.ts` | 新（从 `workspace.ts` 移出） | 哈希、限大小读取、判断文字、按段检查路径 |
| `app/server/adapters/note-folder.ts` | 新 | 只碰你设的文件夹：查找、读、核对后替换 |
| `app/server/notes/store.ts` | 新 | 文件夹设置、每页的对应关系 |
| `app/server/notes/folder-service.ts` | 新 | 规则：标识、写入、拿来、冲突 |
| `app/server/notes/service.ts` | 改 | 改名、删除时带上对应关系 |
| `app/server/http/note-folder.ts` | 新 | 接口 |
| `app/server/db.ts`、`config.ts`、`main.ts`、`shared/contracts.ts` | 改 | 迁移 9；去掉 `WL_VAULT_DIR`；接线；数据格式 |
| `app/web/notes/use-folder.ts` | 新 | 查标识 |
| `app/web/notes/FolderSetting.tsx`、`SendPage.tsx`、`TakePage.tsx`、`TwoTexts.tsx` | 新 | 设文件夹、写入、拿来、对照两份 |

```
点“写入” → 先存好这一页 → 那边的内容 = 上次一致的内容？
                               ├ 是 → 旧内容留底 → 替换 → 记下新哈希 →“一致”
                               └ 否 → 对照两份 → 用 WL 的 / 用那边的 / 取消
                                                  └ 带上你看到的版本再核对一次
```

---

### Task 1: 只碰笔记文件夹的适配器

**Files:** Create `adapters/files.ts`、`adapters/note-folder.ts`；Modify `adapters/workspace.ts`；Test `tests/note-folder.test.ts`（新）、`tests/workspace-files.test.ts`

**Interfaces — Produces:**

```ts
// files.ts，从 workspace.ts 原样移出
MAX_BYTES; hashOf(content: Buffer): string; contentOf(file: string): Buffer | null; sizeOf(file: string): number; isSafePart(part: string): boolean
// note-folder.ts
type FolderFile = { path: string; version: string; text: string }   // path 相对文件夹，用 "/"；text 保留 BOM
class NoteFolder {
  static check(folder: string, dataDir: string): string  // 返回真实路径；报错 bad_note_folder
  constructor(folder: string)
  find(words: string): { files: string[]; folders: string[]; more: boolean }  // 最多 50 个文件，看过 20000 项就停
  read(path: string): FolderFile | null       // null 是文件不存在；文件夹本身不在时报 note_folder_missing
  versionOf(path: string): string | null
  replace(path: string, text: string, expected: string | null): Promise<string>  // 对不上报 folder_file_changed
}
```

- [ ] **Step 1（五道关）:** `grep` 出要移动的函数的全部调用处；对这些行跑 `mutator`（`--lines`、`--test-command`，只带 `workspace-files.test.ts` 等相关测试）。活下来的变异补测试，或写明为什么等价。
- [ ] **Step 2:** 只移动，不改行为，已有断言一字不动；同样范围再跑一次 `mutator`，得分不降；全套测试通过。单独提交 `refactor(files): share what every file adapter needs`
- [ ] **Step 3:** 写失败的测试：
  - `check`：不是完整路径、不存在、是文件、在数据文件夹里、包含数据文件夹、与它相同，都拒绝并说明；文件夹本身是链接时可以用。
  - `read`、`replace`：拒绝 `..`、绝对路径、`C:x`、`.obsidian/a.md`、`a.txt`、途中是链接的路径；中文和空格可以。
  - `find`：按词匹配路径，不分大小写；不列链接、`.` 开头的文件夹和非 `.md`；51 个匹配时给 50 个且 `more` 为真。
  - `replace`：`expected` 对不上时原文件不变；子文件夹不存在时会建；替换失败时原文件不变、不留临时文件；前两次改名报 `EPERM`、第三次成功时写入成功；等待重试时那边变了则拒绝；一直 `EBUSY` 约 1 秒后报 `folder_file_busy`。
  - 文件夹整个不见了时，各方法报 `note_folder_missing`，不当成“文件不存在”。
- [ ] **Step 4:** 运行，Expected: FAIL。改名函数从构造参数注入，测试才能模拟 Windows 的占用。
- [ ] **Step 5:** 实现，跑全套测试、类型检查、lint。Expected: 全部成功。
- [ ] **Step 6:** 提交 `feat(notes): reach the learner's notes folder, and nothing outside it`

---

### Task 2: 规则、对应关系和接口

**Files:** Create `notes/store.ts`、`notes/folder-service.ts`、`http/note-folder.ts`；Modify `notes/service.ts`、`db.ts`、`config.ts`、`main.ts`、`http/app.ts`、`http/respond.ts`、`shared/contracts.ts`；Test `tests/notes-folder-service.test.ts`、`tests/http-note-folder.test.ts`（新）、`tests/notes.test.ts`、`tests/config.test.ts`、`tests/tools.test.ts`、`tests/study-store.test.ts`

**Interfaces — Produces:**

```ts
// contracts.ts
type LinkState = "same" | "newer_here" | "newer_there" | "both_changed" | "gone"
type NoteLink = { page: string; path: string; state: LinkState }     // 没有对应关系的页不出现，就是“只在 WL”
type FolderView = { folder: string | null; problem: string | null; links: NoteLink[]; lastFolder: string }
type SendNote = { path: string; base: string; seen?: string | null } // base 是 WL 这页的版本；seen 是你在对照时看到的那边的版本
type TakeNote = { path: string }
type AdoptNote = { path: string; base: string; seen: string }        // 用那边的替换 WL 的
// NoteFolderService
setFolder(folder: string | null): void
view(bookId): FolderView
find(words)
there(path): FolderFile | null
send(bookId, page, SendNote): Promise<void>
take(bookId, TakeNote): { page: string; already: boolean }
adopt(bookId, page, AdoptNote): void
```

接口：`GET/PUT /note-folder`、`GET /note-folder/files?words=`、`GET /note-folder/file?path=`、`GET /books/:id/note-links`、`POST /books/:id/notes/:name/send|adopt`、`POST /books/:id/notes-taken`

迁移 9：

```sql
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE note_links (
  book_id TEXT NOT NULL REFERENCES books(id), page TEXT NOT NULL, path TEXT NOT NULL,
  version TEXT NOT NULL, linked_at TEXT NOT NULL, PRIMARY KEY (book_id, page)
) STRICT;
```

**唯一的写入规则：** 应该看到的版本 = `seen`；没给时，写回原处就是上次一致的哈希，写到新位置就是 `null`（没有文件）。那边现在的版本等于它，或已和 WL 的内容相同，才写。否则报 `folder_file_changed`。

- [ ] **Step 1:** 写失败的测试：
  - 标识六种情况各一条；两边都改成一样的内容时是 `same`；文件夹读不到时 `problem` 有原因、`links` 为空。
  - `send`：第一次写；再写回原处；那边改过、第一次就同名、那边不见了，都拒绝且两边不变；带上正确的 `seen` 后成功，被覆盖的内容在 `file-versions/` 里；`seen` 过时则再拒绝；`base` 过时报 `note_changed`；同一本书另一页已对应这个文件时报 `folder_file_taken`，并说出页名；写到别处后，对应关系换到新位置，旧文件不动。
  - `adopt`：先核对两边，WL 的旧内容留底，之后是 `same`。
  - `take`：逐字节相同；拿过的返回 `already`；同名时叫“ARP 2”；超过 2 MB、不是文字时说明原因，不留下空页。
  - 改名后对应关系还在；删除后没有，那边的文件还在；新建同名页不会继承旧的对应关系。
  - 设置重启后还在；换文件夹后保留对应关系，按新位置重新判断；清空后笔记照常可用。
  - AI 的工具用绝对路径和 `..` 都到不了笔记文件夹；发给模型的内容里没有它的路径。
  - 版本 8 的数据库升级后，原来的对话还在。
  - `WL_VAULT_DIR` 去掉后，设了它也不影响启动。
- [ ] **Step 2:** 运行，Expected: FAIL。
- [ ] **Step 3:** 实现。哈希按大小和修改时间缓存在内存里，没变的文件不重读。
- [ ] **Step 4:** 全套测试、类型检查、lint。Expected: 全部成功。
- [ ] **Step 5:** 提交 `feat(notes): send a page to the notes folder and take one back`
- [ ] **Step 6:** Codex 中期审查：`.venv/bin/python -m tools.judge review --spec docs/superpowers/specs/2026-12-28-notes-workspace-design.md --base main --checkpoint mid`

---

### Task 3: 界面

**Files:** Create `web/notes/use-folder.ts`、`FolderSetting.tsx`、`SendPage.tsx`、`TakePage.tsx`、`TwoTexts.tsx`；Modify `web/api.ts`、`web/notes/Notes.tsx`、`NotePage.tsx`、`web/style.css`；Test `tests/notes-folder.test.tsx`（新）、`tests/notes-panel.test.tsx`

```
┌ [ARP ●] [易错点]        [+] [全部] [收起] ┐    全部：
│ 网络/ARP.md · 有改动没写入                │    笔记文件夹：D:\Obsidian\学习 [更改]
│ 已保存       [写入笔记文件夹] [写到别处]  │    [从笔记文件夹拿一页]
│ ……                                        │    ARP      网络/ARP.md · 一致   改名 删除
└───────────────────────────────────────────┘    易错点   只在 WL             改名 删除
```

- [ ] **Step 1:** 写失败的测试：
  - 没设文件夹时，“写入笔记文件夹”先让你填；填错时显示原因，输入的字还在。
  - 第一次写入：给出上次用的子文件夹和页名，可以改；子文件夹不存在时注明“会新建”。第二次点一下就写到原处。
  - 点写入时有没存的字：先保存；保存失败就不写，并说明原因。
  - 对照两份：显示差异和三个按钮“用 WL 的覆盖”“用那边的替换”“取消”；点之前那边又变了，就换成最新的一份并说明。
  - 那边不见了：“在原处重新建”“写到别处”“取消”。
  - 拿一页：输入文字就搜索；选中后打开；拿过的直接打开已有的那页；超过 50 个时提示再输入几个字。
  - 六种标识的文字和设计一致；侧边栏收起时不查；窗口重新得到焦点时马上查。
  - 文件夹读不到时，只显示原因，编辑和自动保存照常。
  - 那边内容里的 HTML 按文字显示。
- [ ] **Step 2:** 运行，Expected: FAIL。
- [ ] **Step 3:** 实现。`TwoTexts` 和 `Difference` 共用同一段 `unifiedMergeView` 设置，移到 `editor.ts`。
- [ ] **Step 4:** 全套测试、类型检查、lint、`npm run build`。Expected: 全部成功。
- [ ] **Step 5:** 提交 `feat(web): choose what goes to the notes folder and what comes back`

---

### Task 4: 真浏览器检查、最终审查和试用

- [ ] **Step 1:** 在 Chromium 和 Firefox 里用临时文件夹走一遍：设文件夹、写入、那边改了再写、三种选择、不见了、拿来、写回、断开文件夹。每一步核对磁盘上的字节，并确认没有点按钮时那边的文件没有变过。
- [ ] **Step 2:** `docs/development.md` 如果提到 `WL_VAULT_DIR` 就更新。`.env.example` 我不能读，请所有者自己看一眼有没有这一行。
- [ ] **Step 3:** 推送，等 Linux 和 Windows 的 CI 通过；Codex 最终审查（`--checkpoint final`）。

**里程碑 C2：** 所有者在 Windows 上用真的 Obsidian 库的**副本**试用：写一页过去、在 Obsidian 里改几个字、回 WL 看标识、再写一次并选择；拿一篇旧笔记来续写再写回。通过后开 PR，由所有者批准。

## 需求对照

| 设计 | Task |
|---|---|
| §2 六种标识、全部页里拿来 | 2、3 |
| §5 设文件夹、写入、拿来、不覆盖 | 1、2、3 |
| §6 边界 | 1 |
| §7 出错时 | 1、2、3 |
| §9 AI 到不了、路径、升级 | 1、2 |

**已知限制：**
- 你在 Obsidian 里开着同一篇、字还没存时点写入，Obsidian 会自己合并，可能丢掉刚打的几个字。WL 看不到它没存的内容，写入前先停笔两三秒。
- WL 里的图解和 demo 写过去后，在 Obsidian 里显示不出来。
- 核对和替换之间有极短的空隙，别的程序恰好在这时写入，WL 发现不了。
