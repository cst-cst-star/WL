// Throwaway spike: does Sign in with ChatGPT work for an app named "WL", with text, history and an image?
// Usage: node chatgpt.mjs [image.png] [model-id]
// The credential stays in memory and is gone when the script ends. Tokens are never printed.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { createInterface } from "node:readline/promises";
import { createModels, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";

const PREFERRED = ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6-sol", "gpt-5.6-sol", "gpt-5.5"];
const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
const imagePath = process.argv[2] ?? new URL("./test.png", import.meta.url);
const wantedModel = process.argv[3];

function openBrowser(url) {
  const [cmd, args] = process.platform === "win32"
    ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
    : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const deviceId = randomUUID();
const models = createModels({ credentials: new InMemoryCredentialStore() });
models.setProvider(openaiProvider());

async function login() {
  await models.login("openai", "oauth", {
    signal: AbortSignal.timeout(5 * 60_000),
    prompt: (p) => rl.question("在浏览器里完成登录即可。如果浏览器没有跳回来，把最后的网址粘贴到这里：\n", { signal: p.signal }),
    notify: (event) => {
      if (event.type !== "auth_url") return;
      console.log(`正在打开浏览器。没有打开的话，手动访问：\n${event.url}\n`);
      openBrowser(event.url);
    },
  }, { agentName: "WL", getDeviceId: () => deviceId });
}

// The plan's catalog is { models: [{ slug, display_name, visibility }] }, not the { data: [{ id }] } of API keys.
async function planModels() {
  const resolved = await models.getAuth("openai");
  const response = await fetch("https://api.openai.com/v1/models", {
    headers: { authorization: `Bearer ${resolved.auth.apiKey}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  const body = await response.json();
  if (!Array.isArray(body.models)) throw new Error(`unexpected shape, keys: ${Object.keys(body).join(", ")}`);
  return body.models.filter((m) => m.visibility === "list").map((m) => m.slug);
}

async function pickModel() {
  const ids = await planModels().catch((error) => {
    console.log(`模型列表不可用（${error.message}），改用默认模型。`);
    return [];
  });
  if (ids.length) console.log(`套餐可用的模型：${ids.join(", ")}`);
  const id = wantedModel ?? PREFERRED.find((m) => ids.includes(m)) ?? ids[0] ?? PREFERRED[0];
  // The plan may offer a model newer than pi's catalog: reuse a known model's settings under its name.
  return models.getModel("openai", id) ?? { ...models.getModel("openai", PREFERRED[0]), id, name: id };
}

async function ask(model, messages, label) {
  const started = performance.now();
  let first;
  let chunks = 0;
  console.log(`\n--- ${label}`);
  const stream = models.streamSimple(
    model,
    { systemPrompt: "你是学习助手，用中文简短回答。", messages },
    { signal: AbortSignal.timeout(120_000), maxRetries: 0 },
  );
  for await (const event of stream) {
    if (event.type === "text_delta") {
      first ??= performance.now() - started;
      chunks += 1;
      process.stdout.write(event.delta);
    } else if (event.type === "error") {
      throw new Error(event.error.errorMessage ?? event.reason);
    }
  }
  const answer = await stream.result();
  const total = performance.now() - started;
  console.log(`\n[首字 ${((first ?? total) / 1000).toFixed(1)} 秒，共 ${(total / 1000).toFixed(1)} 秒，${chunks} 段；输入 ${answer.usage.input} / 缓存 ${answer.usage.cacheRead} / 输出 ${answer.usage.output} tokens]`);
  return answer;
}

const user = (content) => ({ role: "user", content, timestamp: Date.now() });
let step = "登录";
try {
  const data = (await readFile(imagePath)).toString("base64");
  const mimeType = MIME[extname(String(imagePath)).toLowerCase()];
  if (!mimeType) throw new Error("the image must be png, jpg or webp");
  await login();
  console.log("登录成功。");
  step = "选择模型";
  const model = await pickModel();
  console.log(`使用模型：${model.id}`);
  step = "文字";
  const history = [user("我的暗号是“青石板”。请用两句话解释间接寻址。")];
  history.push(await ask(model, history, "1/3 文字，流式"));
  step = "历史";
  history.push(user("我的暗号是什么？只回答暗号。"));
  history.push(await ask(model, history, "2/3 历史，应回答：青石板"));
  step = "图片";
  history.push(user([
    { type: "text", text: "把图里的内容抄下来，公式用 LaTeX。" },
    { type: "image", data, mimeType },
  ]));
  await ask(model, history, "3/3 图片");
  console.log("\n三项都完成。请对照图片，看抄写是否正确。");
} catch (error) {
  console.error(`\n失败在“${step}”：${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  rl.close();
}
