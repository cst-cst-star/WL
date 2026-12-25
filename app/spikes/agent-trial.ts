/**
 * THROWAWAY trial, never to be merged: can the model work freely in an environment of tools on the learner's ChatGPT plan?
 * No rules of WL's own are sent, only the learner's setting. Books are opened read-only; files go to one trial folder.
 */
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { DatabaseSync } from "node:sqlite";
import { createModels, type AssistantMessage, type AuthContext, type Credential, type Message, type Tool } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { z } from "zod";
import { AccountFile } from "../server/adapters/credentials.ts";
import { loadConfig } from "../server/config.ts";

const MAX_REQUESTS = 40;   // only against a loop that never ends
const MAX_RESULT_CHARS = 60_000;
const config = loadConfig(process.env);
const workspace = path.join(config.dataDir, "trial-workspace");

// ---- the environment -------------------------------------------------------------------------------------------------

const db = new DatabaseSync(path.join(config.dataDir, "wl.db"), { readOnly: true });
const Book = z.object({ id: z.string(), title: z.string(), page_count: z.number(), parsed: z.number() });
const book = Book.optional().parse(db.prepare(`SELECT b.id, b.title, b.page_count, COUNT(DISTINCT k.page) AS parsed
  FROM books b JOIN blocks k ON k.book_id = b.id GROUP BY b.id ORDER BY parsed DESC LIMIT 1`).get());
if (!book) stop("书架上还没有解析过的书。先用 WL 打开一节，等它解析完，再运行试验。");

const Row = z.object({ page: z.number(), type: z.string(), text: z.string() });
const rows = z.array(Row).parse(db.prepare("SELECT page, type, text FROM blocks WHERE book_id = ? ORDER BY page, ord").all(book.id))
  .filter((row) => row.type !== "margin" && row.text.trim());
const pages = Map.groupBy(rows, (row) => row.page);
const parsedPages = [...pages.keys()].toSorted((a, b) => a - b);

const inWorkspace = (name: string): string => {
  const file = path.resolve(workspace, name);
  if (!file.startsWith(workspace + path.sep)) throw new Error("Outside the workspace. Only files in the workspace can be used.");
  return file;
};
const clip = (text: string) => text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n[cut: too long, ask for less]` : text;

const define = <S extends z.ZodType>(name: string, description: string, schema: S, run: (input: z.infer<S>) => string) => ({
  tool: { name, description, parameters: z.toJSONSchema(schema) } satisfies Tool,
  run: (input: unknown) => clip(run(schema.parse(input))),
});
const tools = [
  define("list_contents", "The open textbook: its title, its contents with page ranges, and which pages have text.", z.object({}), () => {
    const sections = z.array(z.object({ title: z.string(), level: z.number(), start_page: z.number(), end_page: z.number() }))
      .parse(db.prepare("SELECT title, level, start_page, end_page FROM sections WHERE book_id = ? ORDER BY ord").all(book.id));
    return [`${book.title} (${book.page_count} pages)`, `Pages with text: ${ranges(parsedPages)}`,
      ...sections.map((s) => `${"  ".repeat(Math.max(0, s.level - 1))}${s.title} (p.${s.start_page}-${s.end_page})`)].join("\n");
  }),
  define("read_pages", "Reads the text of pages of the open textbook. The numbers are PDF pages, as in list_contents.",
    z.object({ from: z.int().min(1), to: z.int().min(1) }), ({ from, to }) => {
      if (to < from) throw new Error("`to` is before `from`.");
      return Array.from({ length: Math.min(to, book.page_count) - from + 1 }, (_, i) => from + i)
        .map((page) => `[p.${page}]\n${pages.get(page)?.map((row) => row.type === "equation" ? `$$${row.text}$$` : row.text).join("\n") ?? "(no text: this page has not been parsed)"}`).join("\n\n");
    }),
  define("search_book", "Finds words in the open textbook. Returns the pages and the paragraphs around them.", z.object({ words: z.string().min(1) }), ({ words }) => {
    const found = rows.filter((row) => row.text.toLowerCase().includes(words.toLowerCase())).slice(0, 40);
    return found.map((row) => `[p.${row.page}] ${row.text.slice(0, 300)}`).join("\n") || "Nothing found.";
  }),
  define("list_files", "Lists the files in your own workspace.", z.object({}), () =>
    fs.readdirSync(workspace, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => path.relative(workspace, path.join(entry.parentPath, entry.name))).join("\n") || "Empty."),
  define("read_file", "Reads a file in your own workspace.", z.object({ name: z.string() }), ({ name }) => fs.readFileSync(inWorkspace(name), "utf8")),
  define("write_file", "Writes a file in your own workspace, replacing it if it exists.", z.object({ name: z.string(), content: z.string() }), ({ name, content }) => {
    const file = inWorkspace(name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return "Written.";
  }),
];

function ranges(numbers: number[]): string {
  const found: [number, number][] = [];
  for (const n of numbers) {
    const last = found.at(-1);
    if (last && last[1] === n - 1) last[1] = n; else found.push([n, n]);
  }
  return found.map(([a, b]) => a === b ? `${a}` : `${a}-${b}`).join(", ");
}

// ---- the model -------------------------------------------------------------------------------------------------------

const isSignIn = (value: unknown): value is Credential => z.looseObject({ type: z.literal("oauth"), access: z.string() }).safeParse(value).success;
const account = new AccountFile<Credential>(path.join(config.dataDir, "account.json"), isSignIn, () => undefined);
if (!await account.read("openai")) stop("还没有登录 ChatGPT。先在 WL 的“AI 连接”里登录，再运行试验。");
const nothing: AuthContext = { env: () => Promise.resolve(undefined), fileExists: () => Promise.resolve(false) };   // never a paid key
const pi = createModels({ credentials: account, authContext: nothing });
const provider = builtinProviders().find((candidate) => candidate.id === "openai");
if (!provider) stop("连接组件里没有 openai。");
pi.setProvider(provider);
const modelId = config.model ?? await account.chosenModel("openai") ?? "gpt-6.2-sol";
const model = pi.getModel("openai", modelId);
if (!model) stop(`连接组件还不认识模型 ${modelId}，请在 WL 里换一个再试。`);

type Used = { tools: string[]; /** pages read */ read: Set<number>; searches: number; text: string; seconds: number; requests: number; tokens: number };
const SearchCall = z.looseObject({
  type: z.literal("response.output_item.done"),
  item: z.looseObject({ type: z.literal("web_search_call"), action: z.looseObject({ query: z.string().optional(), url: z.string().nullish() }).optional() }),
});

type Way = { verbosity?: "high"; plain?: boolean };

/** One question: the model works until it stops asking for tools. */
async function ask(history: Message[], setting: string, question: string, way: Way = {}): Promise<Used> {
  const started = Date.now();
  const used: Used = { tools: [], read: new Set(), searches: 0, text: "", seconds: 0, requests: 0, tokens: 0 };
  history.push({ role: "user", content: question, timestamp: Date.now() });
  while (used.requests < MAX_REQUESTS) {
    used.requests++;
    let answer: AssistantMessage | null = null;
    const context = { ...(setting ? { systemPrompt: setting } : {}), messages: history, ...(way.plain ? {} : { tools: tools.map(({ tool }) => tool) }) };
    for await (const event of pi.streamSimple(model as NonNullable<typeof model>, context, {
      reasoning: "medium", maxRetries: 0, signal: AbortSignal.timeout(300_000),
      onPayload: (payload) => {
        const body = z.looseObject({ tools: z.array(z.unknown()).optional() }).parse(payload);
        return { ...body, ...(way.plain ? {} : { tools: [...body.tools ?? [], { type: "web_search" }] }), ...(way.verbosity ? { text: { verbosity: way.verbosity } } : {}) };
      },
      onProviderStreamEvent: (event) => {
        const call = SearchCall.safeParse(event);
        if (!call.success) return;
        used.searches++;
        console.log(`  · 联网：${call.data.item.action?.query ?? call.data.item.action?.url ?? "（没有给出搜索词）"}`);
      },
    })) {
      if (event.type === "text_delta") { process.stdout.write(event.delta); used.text += event.delta; }
      else if (event.type === "error") throw new Error(event.error.errorMessage ?? "unknown error");
      else if (event.type === "done") answer = event.message;
    }
    if (!answer) throw new Error("the stream has no end");
    if (used.text && !used.text.endsWith("\n")) { process.stdout.write("\n"); used.text += "\n"; }
    history.push(answer);
    used.tokens += answer.usage.input + answer.usage.cacheRead + answer.usage.output;
    const calls = answer.content.filter((part) => part.type === "toolCall");
    if (!calls.length) break;
    for (const call of calls) {
      let text: string;
      let isError = false;
      try {
        const known = tools.find(({ tool }) => tool.name === call.name);
        if (!known) throw new Error(`There is no tool ${call.name}.`);
        text = known.run(call.arguments);
        if (call.name === "read_pages") for (let p = Number(call.arguments.from); p <= Number(call.arguments.to); p++) used.read.add(p);
      } catch (error) {
        isError = true;
        text = error instanceof Error ? error.message : "failed";
      }
      used.tools.push(call.name);
      console.log(`  · ${call.name} ${JSON.stringify(call.arguments).slice(0, 120)}${isError ? "（失败）" : ""}`);
      history.push({ role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text }], isError, timestamp: Date.now() });
    }
  }
  used.seconds = Math.round((Date.now() - started) / 1000);
  return used;
}

// ---- the trial -------------------------------------------------------------------------------------------------------

/** Provider messages can quote a token. */
const safe = (error: unknown) => (error instanceof Error ? error.message : "unknown").replace(/(Bearer\s+|sk-|eyJ)[\w.~+/=-]+/g, "[hidden]").slice(0, 600);
function stop(message: string): never { console.error(message); process.exit(1); }

async function check(name: string, setting: string, question: string, passed: (used: Used) => boolean): Promise<string> {
  console.log(`\n==== ${name}\n设定：${setting || "（空）"}\n问：${question}\n`);
  try {
    const used = await ask([], setting, question);
    return `${passed(used) ? "通过" : "没通过"}  ${name}：${used.seconds} 秒，请求 ${used.requests} 次，工具 ${used.tools.length} 次，联网 ${used.searches} 次，约 ${used.tokens} token`;
  } catch (error) {
    return `出错    ${name}：${safe(error)}`;
  }
}

fs.mkdirSync(workspace, { recursive: true });
const first = parsedPages[Math.floor(parsedPages.length / 2)] ?? 1;
const range = `第 ${first}–${Math.min(first + 1, parsedPages.at(-1) ?? first)} 页`;
console.log(`教材：${book.title}\n有文字的页：${ranges(parsedPages)}\n模型：${modelId}\n工作区：${workspace}`);

if (process.argv.includes("--compare")) {
  // The same question each time; only what is named changes. This shows what makes an answer short.
  const question = "ARP 是什么？它是怎么工作的？";
  const ways: [name: string, setting: string, way: Way][] = [
    ["A 现在的方式", "", {}],
    ["B 不给工具，纯聊天", "", { plain: true }],
    ["C 详细程度调到高", "", { verbosity: "high" }],
    ["D 详细程度高，设定里要求图解和例子", "讲完整一些，配上图解、例子和易错点。", { verbosity: "high" }],
  ];
  const results: string[] = [];
  for (const [name, setting, way] of ways) {
    console.log(`\n==== ${name}\n`);
    try {
      const used = await ask([], setting, question, way);
      fs.writeFileSync(path.join(workspace, `compare-${name.slice(0, 1)}.md`), used.text);
      results.push(`${name}：${used.text.length} 字，${used.seconds} 秒，工具 ${used.tools.length} 次，联网 ${used.searches} 次，约 ${used.tokens} token`);
    } catch (error) {
      results.push(`${name}：出错 ${safe(error)}`);
    }
  }
  console.log(`\n==== 结果（全文在工作区的 compare-A.md 到 compare-D.md）\n${results.join("\n")}`);
  db.close();
  process.exit(0);
}

if (!process.argv.includes("--chat")) {
  const note = path.join(workspace, "trial-note.md");
  fs.rmSync(note, { force: true });
  const results = [
    await check("1 联网搜索", "", "上网查一下 Node.js 现在最新的 LTS 版本是多少，给出网址。", (used) => used.searches > 0 && used.text.includes("http")),
    await check("2 自己翻书", `这次看${range}。`, "这部分讲了什么？", (used) => used.read.has(first) && used.text.length > 50),
    await check("3 翻书、联网、写文件一起用", `这次看${range}。`, "挑这部分的一个概念，再上网找一个教材外的例子，把两者写成简短的笔记，存成 trial-note.md。",
      (used) => used.read.has(first) && used.searches > 0 && fs.existsSync(note) && fs.readFileSync(note, "utf8").trim().length > 50),
  ];
  console.log(`\n==== 结果\n${results.join("\n")}`);
}

console.log("\n==== 自己聊\n分两步：先写一次设定，按回车；再写问题，按回车，AI 才会回答。问题空着按回车就退出。");
const input = createInterface({ input: process.stdin, output: process.stdout });
const lines = input[Symbol.asyncIterator]();
const line = async (prompt: string): Promise<string> => {
  input.setPrompt(prompt);   // written any other way, the terminal draws "> " over it
  input.prompt();
  const next = await lines.next();
  return next.done ? "" : next.value;
};
const setting = (await line("第一步，设定（可以空着）：")).trim();
console.log(setting ? `设定已记下：${setting}\n现在请提问。` : "没有设定。现在请提问。");
const history: Message[] = [];
for (let question = (await line("你的问题：")).trim(); question; question = (await line("你的问题：")).trim()) {
  const before = history.length;
  try {
    const used = await ask(history, setting, question);
    console.log(`  （${used.seconds} 秒，请求 ${used.requests} 次，约 ${used.tokens} token）`);
  } catch (error) {
    history.length = before;   // half a round would make the next request invalid
    console.log(`  出错：${safe(error)}`);
  }
}
input.close();
db.close();
