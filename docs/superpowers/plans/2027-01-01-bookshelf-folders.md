# 书架文件夹 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在书架上建文件夹，把书分门别类，不碰电脑上的 PDF。

**Architecture:** 数据库加 `folders` 表，`books` 加 `folder_id`。新的 `ShelfStore` 只管“哪本书在哪个文件夹”，`LibraryStore` 照旧管书和小节。浏览器一次读完整个书架（`GET /api/shelf`），每次改动后重新读取。

**Tech Stack:** 不加新依赖。

**Spec:** `docs/superpowers/specs/2027-01-01-bookshelf-folders-design.md`

**范围：** 分支 `feat/bookshelf-folders`。命令都在 `app/` 里运行。

## 选择和理由

| 决定 | 理由 | 没选的 |
|---|---|---|
| `Book` 类型不变，另设 `ShelfBook = Book + folderId` | 解析、对话、阅读都不关心文件夹，不必知道它 | 给 `Book` 加字段：无关的代码和测试都要改 |
| 文件夹和书用一个接口一起给 | 一次读到的一定对得上，不会出现“书在一个不存在的文件夹里” | 两个接口各读一次 |
| 外键用 `ON DELETE SET NULL` | 数据库保证删文件夹只会让书回到外面 | 程序先改书再删：漏一步就会出错 |
| “移到…”点开是一排按钮 | 键盘在收起的 `<select>` 上按方向键就会改值，书会被误移 | `<select>` |
| 重名由程序比较，不靠 SQLite 的 `NOCASE` | `NOCASE` 只认 ASCII 字母，不管全角半角 | 只用 `UNIQUE` |

## Global Constraints

- 不移动、不改名、不写任何 PDF。
- 数据库只在 `MIGRATIONS` 末尾追加（现在 10 条，新的是第 11 条）。
- 文件夹名：去掉首尾空白后 1 到 60 个字；NFKC 加小写后相同就算重名。
- 文件夹编号由程序用 `randomUUID()` 给出。
- 日志不记文件夹名和书名。界面和报错用中文；代码、注释、提交信息用英文；提交不加 Claude 署名。
- 计划外的决定从 `R-88` 起编号，记进设计文档，和代码同一个提交。

## Review Focus

1. 在两个标签页里整理：一边删了文件夹，另一边还往里移书。要说明原因并刷新书架，书不丢。（Task 1、2）
2. 书名或文件夹名很长，窗口又窄：名称换行或截短，按钮仍然点得到。（Task 3，真浏览器）
3. 连点两次“新建”或“移到”：只生效一次，不冒出重名的报错。（Task 2）
4. 浏览器里记的收起状态坏了，或者指向已删除的文件夹：书架照常打开。（Task 2）
5. 用中文输入法打文件夹名，按回车选词：不能提前提交。用 `<form>` 的提交，不自己监听回车。（Task 3，真浏览器）

## 文件结构

| 文件 | 变化 | 职责 |
|---|---|---|
| `app/shared/contracts.ts` | 改 | `Folder`、`ShelfBook`、`Shelf`、`FolderName` |
| `app/server/db.ts` | 改 | 迁移 11 |
| `app/server/library/shelf.ts` | 新 | `ShelfStore` |
| `app/server/http/shelf.ts` | 新 | 文件夹的接口 |
| `app/server/http/books.ts`、`app.ts`、`respond.ts`、`main.ts` | 改 | 导入时带文件夹；接线；状态码 |
| `app/web/Shelf.tsx` | 新 | 文件夹和书的列表，改名、删除、移动 |
| `app/web/Library.tsx`、`api.ts`、`style.css` | 改 | 读取书架、新建、导入；外观 |

---

### Task 1: 存储和接口

**Files:** Create `server/library/shelf.ts`、`server/http/shelf.ts`、`tests/shelf.test.ts`、`tests/http-shelf.test.ts`；Modify `shared/contracts.ts`、`server/db.ts`、`server/http/books.ts`、`server/http/app.ts`、`server/http/respond.ts`、`server/main.ts`，以及调用 `createApp` 的测试（补上 `shelf`）

**Interfaces — Produces:**

```ts
// contracts.ts
Folder = { id: string; name: string }
FolderName = z.string().trim().min(1).max(60)
ShelfBook = Book.extend({ folderId: z.string().nullable() })
Shelf = { folders: Folder[]; books: ShelfBook[] }   // both in the order they are shown

// shelf.ts
class ShelfStore {
  constructor(db: DatabaseSync)
  shelf(): Shelf
  folder(id: string): Folder                            // folder_missing
  addFolder(name: string): Folder                       // folder_name_taken
  renameFolder(id: string, name: string): Folder        // folder_missing, folder_name_taken
  removeFolder(id: string): void                        // folder_missing
  moveBook(bookId: string, folderId: string | null): void   // book_missing, folder_missing
}
```

| 接口 | 请求 | 回答 |
|---|---|---|
| `GET /api/shelf` | | `Shelf` |
| `POST /api/folders` | `{ name }` | 201 `Folder` |
| `PUT /api/folders/:id` | `{ name }` | `Folder` |
| `DELETE /api/folders/:id` | | 204 |
| `PUT /api/books/:id/folder` | `{ folderId: string \| null }` | 204 |
| `POST /api/books` | `{ path, folderId?: string \| null }` | 201 `Book`，和以前一样 |

报错：`folder_missing`（data，404）“这个文件夹已经不在了。”；`folder_name_taken`（data，409）“已经有叫“X”的文件夹了。”；名称不合规矩是 `bad_folder_name`（data，400）“文件夹的名称要有 1 到 60 个字。”，接口不用笼统的 `bad_request`。

迁移 11：

```sql
CREATE TABLE folders (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;
ALTER TABLE books ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;
```

- [ ] **Step 1: 写 `tests/shelf.test.ts`**，用 `openDb` 和真的 `LibraryStore` 导入 `makePdf` 的书。测试名和断言：
  - `folders are sorted by name, pinyin and numbers included, and books stay in the order they were added`：加“第10章”“第2章”“数学”“操作系统”，名称依次是 `["操作系统", "第2章", "第10章", "数学"]`；两本书仍按导入先后
  - `a name that differs only in case, width or outer spaces is taken`：有“Math”时，`" math "`、`"ＭＡＴＨ"` 抛 `{ code: "folder_name_taken" }`；把“Math”改名为“MATH”可以
  - `removing a folder keeps its books and their sections`：删除后 `folderId` 为 `null`，`listSections` 和删除前相等
  - `a book is moved in, over and out; an unknown book or folder is refused and changes nothing`：分别抛 `book_missing`、`folder_missing`，书仍在原处
  - `books from before folders existed stand outside of them`：用 `MIGRATIONS.slice(0, 10)` 建旧库（`user_version` 设为 10）并插入一本书，`openDb` 后 `folderId` 为 `null`
- [ ] **Step 2: 运行** `npx vitest run tests/shelf.test.ts`，预期因为找不到 `shelf.ts` 而失败
- [ ] **Step 3: 实现迁移、类型和 `ShelfStore`。** 排序用 `new Intl.Collator("zh-CN", { numeric: true })`；查重和写入放在同一个 `transaction` 里；移动时先查书和文件夹，再更新
- [ ] **Step 4: 再运行**，预期通过
- [ ] **Step 5: 写 `tests/http-shelf.test.ts`**：
  - `folders can be made, renamed and removed`：201、200、204，`GET /api/shelf` 随之变化
  - `an empty or too long name is refused with the rule`：`"  "` 和 61 个字都是 400 `bad_folder_name`；60 个字可以
  - `an import can name a folder, and a missing one is refused before anything is added`：不存在的文件夹是 404，书架仍为空
  - `importing a known book again without a folder leaves it where it is, and with one moves it`
- [ ] **Step 6: 运行**，预期失败；**实现接口**：`POST /books` 在 `importBook` 之前调用 `shelf.folder(folderId)`，之后仅在 `folderId` 不为空时 `moveBook`；**再运行**，预期通过
- [ ] **Step 7: 检查** `npm run typecheck && npm run lint && npx vitest run`，预期全部通过
- [ ] **Step 8: 提交** `feat(server): keep books in folders`

### Task 2: 书架界面

**Files:** Create `web/Shelf.tsx`、`tests/shelf.test.tsx`；Modify `web/Library.tsx`、`web/api.ts`、`tests/library-page.test.tsx`（假接口从 `listBooks` 换成 `shelf`）

**Interfaces:**
- Consumes: Task 1 的类型和接口
- Produces:

```ts
// api.ts; listBooks stays for main.tsx
shelf(): Promise<Shelf>
addFolder(name: string): Promise<Folder>
renameFolder(id: string, name: string): Promise<Folder>
removeFolder(id: string): Promise<void>
moveBook(bookId: string, folderId: string | null): Promise<void>
importBook(path: string, folderId: string | null): Promise<Book>

// Shelf.tsx
/** `change` runs one change at a time and reads the shelf again, also after a failure; it rejects with the reason. */
Shelf(props: { shelf: Shelf; busy: boolean; onOpen: (book: Book) => void; api: Pick<Api, "addFolder" | "renameFolder" | "removeFolder" | "moveBook">;
  change: (work: () => Promise<unknown>) => Promise<void> })
FolderForm(props: { label: string; initial?: string; busy: boolean; onSave: (name: string) => Promise<void>; onCancel: () => void })
```

行为：
- 文件夹标题是 `<button aria-expanded>`，写“名称”和“N 本”。“改名”“删除”“移到…”的 `aria-label` 是“改名 数学”“删除 数学”“移动 书名”。
- 收起的文件夹编号以 JSON 数组存在 `remember("folded-folders", …)`；读出后用 Zod 校验，不合格就当作没有。
- 删除时原处显示“删除“数学”？里面的 2 本书会回到外面。”和“删除”“取消”；空文件夹只问“删除“数学”？”。
- 同一时刻只开着一处改名、删除或移动；进行中按钮不可用。
- 空文件夹展开时写“还没有书。点书旁边的“移到…”放进来。”
- 导入框旁的选择框标签是“放进”，第一项“不放文件夹”，只在有文件夹时出现。

- [ ] **Step 1: 写 `tests/shelf.test.tsx`**，用内存里的假接口（一个小对象，真的改 `Shelf`）：
  - `without folders the shelf only offers to make one`：没有“放进”，没有“改名”；有“新建文件夹”
  - `a book is moved into a folder and out again`：点“移动 书”后不列出它现在所在的文件夹；移动后这本书在该文件夹的列表里
  - `a folder made while moving a book gets the book`：`addFolder` 后 `moveBook` 收到新编号
  - `a refused name shows the reason and keeps the words`
  - `removing says how many books come back out, and nothing is removed before the answer`
  - `a folded folder is still folded when the shelf opens again, and broken memory folds nothing`：先存 `"{"` 再渲染，书都看得见
  - `a second click while a change runs does nothing`：`addFolder` 只被调用一次
  - `when a folder is gone the reason is shown and the shelf is read again`
  - `an import goes into the chosen folder`：`importBook` 收到 `(path, 文件夹编号)`；没选时收到 `(path, null)`
- [ ] **Step 2: 运行** `npx vitest run tests/shelf.test.tsx tests/library-page.test.tsx`，预期失败
- [ ] **Step 3: 实现 `api.ts`、`Shelf.tsx`、`Library.tsx`**；书架读不出来时显示原因和“重新读取”按钮
- [ ] **Step 4: 再运行**，预期通过；然后 `npm run typecheck && npm run lint && npx vitest run`
- [ ] **Step 5: 提交** `feat(web): folders on the bookshelf`

### Task 3: 外观和真浏览器检查

**Files:** Modify `web/style.css`、设计文档（写“结果”一节）

- [ ] **Step 1: 写样式**，只用已有的颜色和圆角变量；文件夹名 1rem 加粗，里面的书缩进 1rem；书那一行改成“打开”按钮占满、右边一个安静的“移到…”；现在的 `.books button` 规则只留给“打开”按钮
- [ ] **Step 2: 用临时数据目录启动**（`WL_DATA_DIR=<临时目录> npm start`），导入 `PDFdoc` 里的书，在 1000 和 700 像素宽的窗口截图。看：没有文件夹、有展开和收起的、改名中、删除确认、移动列表、60 个字的文件夹名
- [ ] **Step 3: 实际操作一遍**：新建、移动、收起后刷新、删除、只用键盘完成一次移动；能用中文输入法就试回车选词，不能试就在“结果”里写明
- [ ] **Step 4: 核对 PDF 没变**：操作前后 `sha256sum PDFdoc/*.pdf` 相同
- [ ] **Step 5: 全部检查** `npm run typecheck && npm run lint && npx vitest run && npm run build`
- [ ] **Step 6: 提交** `style(web): folders on the bookshelf`，之后由所有者决定是否开 PR
