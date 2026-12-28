# D 侧问的树形目录 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 侧问关掉后还在；用一棵树看清每个问题从哪里引出来，点开就能接着问；AI 按一句话整理侧问时，看得到每条的起点。

**Architecture:** 树不另存：数据库给出一节里的所有问题行，纯函数 `treeOf` 按起点拼成树，界面和“查学习记录”工具都用它。关闭小窗不再停止回答；排队规则给主对话留一个位置。

**Tech Stack:** 不加新依赖。

**Spec:** `docs/superpowers/specs/2026-12-28-side-questions-design.md`

**范围：** 里程碑 D，分支 `feat/side-questions`。

## 选择和理由

| 决定 | 理由 | 没选的 |
|---|---|---|
| 一个接口给出这一节的所有行，浏览器里拼树 | 树、回答下的标记、小窗的“从哪来”都要用同一份数据，一次查完就一致 | 每处各查一次 |
| 拼树的函数放 `shared/`，不读数据库 | AI 的工具在服务端也要同一棵树；纯函数好测 | 用递归 SQL：两边各写一套规则 |
| 先后号 `asked` 由程序在写入时取“现有最大值 + 1” | 项目规则：先后来自明确的字段 | 靠 SQLite 的 `rowid`：`VACUUM` 后可能变 |
| 排队的放一个队列，轮到时跳过暂时不能写的侧问 | 侧问占满 2 个时，后面的主对话不用等 | 两个队列：要另定谁先 |
| 没发出去的字和小窗的历史放在浏览器内存里 | 设计只要求刷新前还在 | 存 `localStorage`：要管清理 |

## Global Constraints

- 侧问的请求里没有设定、主对话和上一层的内容；主对话的请求里没有侧问的内容，除非 AI 主动查。
- 问题和选中的文字只按文字显示，不渲染 Markdown 和 HTML。
- 整个 WL 同时最多写 3 个回答，其中侧问最多 2 个。
- 数据库只在末尾追加迁移（现在是版本 9）。
- 日志不记问题和回答的内容。界面和报错用中文；代码、注释、提交信息用英文；提交不加 Claude 署名。
- 计划外的决定从 `R-83` 起编号，和代码同一个提交。

## Review Focus

1. 侧问在后台写时换到另一节，再回来：树里标“正在回答”，打开后接着收到新字，不重复、不缺。（Task 1、3）
2. 双击“侧问 1”或连点树里两行：只有一个小窗，显示最后点的那条，两条都不停止。（Task 3）
3. 一节里有上百个问题：树能滚动，主对话打字不卡。（Task 3，真浏览器）
4. 问题很长、带换行或 HTML：一行截短，鼠标停上去看全文，按文字显示。（Task 1、3）
5. 起点的回答还在写时就从里面选一段开侧问：挂对地方，两边都写完。（Task 1）

## 文件结构

| 文件 | 变化 | 职责 |
|---|---|---|
| `app/shared/question-tree.ts` | 新 | 行 → 树；某个回答下有哪些侧问 |
| `app/server/study/turns.ts` | 新（从 `service.ts` 移出排队） | 同时写几个、谁先写 |
| `app/server/study/store.ts`、`service.ts`、`http/threads.ts`、`db.ts` | 改 | 迁移 10；读出行；接口 |
| `app/server/tutor/tools.ts` | 改 | 查学习记录带起点，可按节查 |
| `app/web/use-questions.ts` | 新 | 查这一节的行 |
| `app/web/Questions.tsx` | 新 | 树 |
| `app/web/Chat.tsx`、`SideChat.tsx`、`Conversation.tsx`、`Workspace.tsx`、`notes/passage.ts` | 改 | 小窗的开关和返回、标记、出处 |

---

### Task 1: 行、树和排队

**Files:** Create `shared/question-tree.ts`、`server/study/turns.ts`；Modify `shared/contracts.ts`、`server/db.ts`、`server/study/store.ts`、`server/study/service.ts`、`server/http/threads.ts`；Test `tests/question-tree.test.ts`、`tests/turns.test.ts`（新）、`tests/study-store.test.ts`、`tests/study.test.ts`、`tests/http-threads.test.ts`

**Interfaces — Produces:**

```ts
// contracts.ts
/** 主对话的每个问题一行；一条侧问一行。order 是先后号。 */
type QuestionRow = {
  threadId: string; kind: ThreadKind; messageId: string; order: number; text: string
  about: { page: number; text: string } | { quote: string } | null   // 选中的内容；page 来自教材
  from: string | null          // 起点回答的消息编号，只有侧问有
  answers: string[]            // 属于这一行的回答的消息编号
  followUps: number            // 主对话的行总是 0
  status: "answering" | "done" | "unfinished"   // 看这一行最后一个回答
}
// question-tree.ts
type QuestionNode = QuestionRow & { parent: string | null; children: QuestionNode[] }   // parent 是上一层的 messageId
treeOf(rows: QuestionRow[]): QuestionNode[]
sidesOf(rows: QuestionRow[], answerId: string): QuestionRow[]
// turns.ts
class Turns { take(kind: ThreadKind, signal: AbortSignal): Promise<() => void> }   // 返回交还位置的函数，只能生效一次
// StudyService
questions(sectionId: string): QuestionRow[]
thread(threadId: string): Thread
```

接口：`GET /sections/:id/questions`、`GET /threads/:id`

迁移 10：

```sql
ALTER TABLE messages ADD COLUMN asked INTEGER;
UPDATE messages SET asked = rowid;
CREATE UNIQUE INDEX asked_order ON messages(asked);
```

**排队规则：** 总数不到 3，而且（是主对话，或在写的侧问不到 2）才能开始。有人交还位置时，从最早排队的起，找第一个能开始的。

- [ ] **Step 1（五道关）:** `grep` 出 `#turn`、`#release`、`#active`、`#waiting` 的全部使用处；对这些行跑 `mutator`，活下来的变异补测试或写明为什么等价。
- [ ] **Step 2:** 只把现在的排队原样移到 `turns.ts`（还不分主对话和侧问），已有断言不动，全套测试通过，`mutator` 得分不降。单独提交 `refactor(study): move the queue of answers out of the service`
- [ ] **Step 3:** 写失败的测试：
  - `treeOf`：四种起点各在正确的位置；三层；同层按 `order` 排，和传入的顺序无关；起点找不到时挂在最外层；起点成环时每行仍只出现一次。
  - `Turns`：两条侧问在写时第三条等着、主对话马上开始；侧问结束后排队的侧问开始；3 个都占满时主对话排队；排队时中止就离开队列，不占位置；同一个位置交还两次只算一次。
  - `store`：先后号跨对话连续；重启后不变；版本 9 的数据库升级后，旧侧问的先后和写入顺序一致，消息内容不变。
  - `questions`：追问数；没发出问题的侧问不出现；三种状态，包括 WL 关掉时被打断的算 `unfinished`；只有这一节的；从正在写的回答里开的侧问挂对地方。
  - 主对话和侧问的请求内容和以前一样（Global Constraints 第一条）。
- [ ] **Step 4:** 运行，Expected: FAIL。
- [ ] **Step 5:** 实现。全套测试、类型检查、lint。Expected: 全部成功。
- [ ] **Step 6:** 提交 `feat(study): tell where every question came from, and keep a place for the main conversation`

---

### Task 2: AI 查学习记录时看得到起点

**Files:** Modify `server/tutor/tools.ts`、`server/study/service.ts`；Test `tests/tools.test.ts`、`tests/study.test.ts`

**Interfaces:** `search_history` 加可选参数 `section: string`（`list_contents` 里的标题）。`Conversation` 加 `about`、`from`（上一层对话的编号，如 `c3`）和提问时的问题。

- [ ] **Step 1:** 写失败的测试：
  - 不带词列出时，当前一节的在前；每条侧问写明：从教材第几页的哪段，或从 `c3` 的哪句话问起。
  - `section` 只留那一节；标题不存在时说明原因，并提示先看目录；两节同名时都算。
  - `read_history` 的开头也写起点。
  - 侧问仍然没有这两个工具。
  - 工具说明里有设计 §3 的三条默认（没说范围指当前一节；没说哪页指打开着的笔记；都没有就问或新建）。
- [ ] **Step 2:** 运行，Expected: FAIL。
- [ ] **Step 3:** 实现。全套测试、类型检查、lint。Expected: 全部成功。
- [ ] **Step 4:** 提交 `feat(tutor): show the AI where side questions came from`
- [ ] **Step 5:** Codex 中期审查：`.venv/bin/python -m tools.judge review --spec docs/superpowers/specs/2026-12-28-side-questions-design.md --base main --checkpoint mid`

---

### Task 3: 界面

**Files:** Create `web/use-questions.ts`、`web/Questions.tsx`；Modify `web/api.ts`、`Chat.tsx`、`SideChat.tsx`、`Conversation.tsx`、`SelectionCard.tsx`、`Workspace.tsx`、`notes/passage.ts`、`style.css`；Test `tests/questions.test.tsx`（新）、`tests/chat.test.tsx`、`tests/passage.test.ts`、`tests/workspace.test.tsx`

**Interfaces — Produces:**

```ts
useQuestions(api, sectionId, watching: boolean): { rows: QuestionRow[]; problem: string | null; refresh(): Promise<void> }  // watching 时每 2 秒
Questions: { title; rows; open: string | null /* 正在看的 threadId */; problem; onRetry; onMain(messageId); onSide(threadId) }
Talk 加 { sides?: (answerId: string) => QuestionRow[]; onSide?: (threadId: string) => void; show?: { messageId: string } }  // show 滚到那个问题
Record 的第二个参数改为 { page: number } | "main" | "side"
```

小窗的状态：`{ threadId, trail: string[] }`，`trail` 是一路走过来的侧问。从树或标记打开时，`trail` 按树上的上层补齐，所以总能退回上一层；最上面一层没有“返回”。

- [ ] **Step 1:** 写失败的测试：
  - “问题”按钮打开和收起树；行的文字符合设计：选中的文字、页码、“图”、追问数、“正在回答”“没答完”“正在看”；HTML 按文字显示；全文在 `title` 里。
  - 树用 `role="tree"`，方向键移动、展开和折叠，回车打开。
  - 点主对话的问题：树收起，滚到那一条并短暂标出；点侧问：打开小窗，内容完整，能续问。
  - 关闭、按 Esc、换一条、退回上一层、换一节：都不调用 `stop`；“停止”才调用。原来断言关闭会停止的测试（`chat.test.tsx`）按设计改掉。
  - 回答下的标记：没有侧问不显示；一条直接打开；几条先列出来；小窗里的回答也有。
  - 小窗里选中一段：追问带上那段，再开侧问，记到笔记；再开的侧问能返回上一层。
  - 没发出去的字：关闭、换一条再回来还在；发出后清空；发送失败时还在。
  - 新侧问发出后，树和标记马上有它，不用等 2 秒。
  - 从侧问记到笔记，出处是“AI 侧问”；主对话仍是“AI 回答”。
  - 树读不出来：说明原因、可以重试，主对话照常。
- [ ] **Step 2:** 运行，Expected: FAIL。
- [ ] **Step 3:** 实现。`useThread` 换到另一条对话时先清空旧消息。树和小窗都收起时不定时查。
- [ ] **Step 4:** 全套测试、类型检查、lint、`npm run build`。Expected: 全部成功。
- [ ] **Step 5:** 提交 `feat(web): find side questions again in a tree`

---

### Task 4: 真浏览器检查、最终审查和试用

- [ ] **Step 1:** 在 Chromium 和 Firefox 里走设计 §7 的真浏览器检查，再加一节 150 个问题的树：打开不超过 0.5 秒，开着时主对话打字不卡。看截图检查宽窄两种布局。C1、C2 的走查再跑一遍，确认没有影响笔记。
- [ ] **Step 2:** 推送，等 Linux 和 Windows 的 CI 通过；Codex 最终审查（`--checkpoint final`）。

**里程碑 D：** 所有者在 Windows 上试用：从回答连着侧问三层，关掉，重启 WL，从树里找回来接着问；看以前的侧问在不在；在主对话里说“把这节的侧问整理进笔记”。通过后开 PR，由所有者批准。

## 需求对照

| 设计 | Task |
|---|---|
| §2 树、挂在哪里、旧侧问 | 1、3 |
| §2 标记、小窗、没发出去的字、出处 | 3 |
| §3 一句话整理 | 2 |
| §4 数据、排队 | 1 |
| §5 出错时 | 1、3 |
| §7 测试 | 1–4 |

**已知限制：**
- 从教材或没选内容开的侧问，只按先后排在这一节下，看不出当时在想哪个问题。
- 树里不能删除或改名，问错的也会留着。
- AI 会不会照工具说明里的默认去做，要用真模型试；自动测试只能确认说明送到了。
