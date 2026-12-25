/** The only place that knows how MinerU is run. Its output is translated by parsing/mineru-convert.ts. */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ParsedBlock } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";
import { convertMineru } from "../parsing/mineru-convert.ts";
import type { PageParser } from "../parsing/queue.ts";

const KEPT_OUTPUT = 8_000;

type Options = {
  command: string;
  /** Put before MinerU's own arguments; tests use it to run a script in MinerU's place. */
  prefixArgs?: string[];
  /** Holds MinerU's output until it has been read. */
  workDir: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: (pages: number) => number;
};

export function mineruParser(options: Options): PageParser {
  const timeoutMs = options.timeoutMs ?? ((pages) => 180_000 + pages * 60_000);
  return async (book, first, last, signal) => {
    const dir = await makeWorkDir(options.workDir);
    try {
      const output = path.join(dir, "result.json");
      const args = [...options.prefixArgs ?? [], "parse", book.path, "-o", output, "-p", `${first}-${last}`, "--tier", "standard", "-f", "middle_json"];
      await run(options.command, args, options.env ?? process.env, timeoutMs(last - first + 1), signal,
        `mineru-kit parse 教材路径 -p ${first}-${last} --tier standard -f middle_json -o test.json`);
      return await readResult(output, first, last);
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  };
}

async function makeWorkDir(parent: string): Promise<string> {
  try {
    await fs.promises.mkdir(parent, { recursive: true });
    return await fs.promises.mkdtemp(path.join(parent, "mineru-"));
  } catch (cause) {
    throw new WlError("resource", "work_dir", `不能在 ${parent} 里写临时文件，请检查磁盘空间和文件夹权限。`, { cause });
  }
}

async function readResult(file: string, first: number, last: number): Promise<ParsedBlock[]> {
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.promises.readFile(file, "utf8"));
  } catch (cause) {
    throw new WlError("model", "mineru_output", "MinerU 运行结束了，但没有给出可用的结果。", { cause });
  }
  return convertMineru(raw, { first, last });
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number, signal: AbortSignal, retryCommand: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      // Without UTF-8 mode, Python on a Chinese Windows can fail while printing.
      env: { ...env, PYTHONUTF8: "1" },
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32",
    });
    let output = "";
    const keep = (chunk: string) => { output = (output + chunk).slice(-KEPT_OUTPUT); };
    child.stdout.setEncoding("utf8").on("data", keep);
    child.stderr.setEncoding("utf8").on("data", keep);

    let ended: WlError | null = null;
    const end = (reason: WlError) => { ended ??= reason; killTree(child); };
    const timer = setTimeout(() => end(new WlError("resource", "mineru_timeout", "MinerU 解析超时。", { retryable: true })), timeoutMs);
    const stop = () => end(new WlError("resource", "mineru_stopped", "解析已停止。", { retryable: true }));
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();

    const finish = (error: WlError | null) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (error) reject(error);
      else resolve();
    };
    child.on("error", (cause: NodeJS.ErrnoException) => finish(ended ?? (cause.code === "ENOENT"
      ? new WlError("resource", "mineru_missing", `没有找到 MinerU（${command}）。安装后，把它的完整路径填进环境变量 WL_MINERU，再重启 WL。`, { cause })
      : new WlError("resource", "mineru_start", `MinerU 启动不了：${cause.code ?? cause.message}`, { cause }))));
    child.on("close", (code) => finish(ended ?? (code === 0 ? null : failure(code, output, retryCommand))));
  });
}

function failure(code: number | null, output: string, command: string): WlError {
  if (/No space left|not enough space|磁盘空间不足/i.test(output)) {
    return new WlError("resource", "disk_full", "磁盘空间不足，MinerU 无法继续。请清理磁盘后点“继续解析”。");
  }
  if (/out of memory|OutOfMemory/i.test(output)) {
    return new WlError("resource", "mineru_oom", "显存或内存不足。", { retryable: true });
  }
  if (blamesModels(output)) {
    return new WlError("resource", "mineru_models", "MinerU 的模型没有下载好。请先在命令行里用 MinerU 单独解析一次这本书的一页，成功后再点“继续解析”。");
  }
  // MinerU's own words are not shown or stored: they can hold download links with keys. The command shows them. It leaves
  // the file's name to the learner, because a name can hold shell code.
  return new WlError("model", "mineru_failed", `MinerU 出错（退出码 ${code ?? "无"}）。想看原因，请在命令行运行下面的命令，把“教材路径”换成这本书的路径：${command}`);
}

/** Looks only at lines that report an error, and the last one: others may mention models that loaded well. */
function blamesModels(output: string): boolean {
  const lines = output.trim().split(/\r?\n/);
  return lines.filter((line, i) => /(?:error|exception)\b/i.test(line) || i === lines.length - 1).some((line) =>
    /huggingface|modelscope/i.test(line) || /\b(?:models?|weights?)\b.*(?:not found|missing|not exist)|no such file.*\bmodels?\b/i.test(line));
}

/** MinerU starts helpers of its own, so the whole process tree has to go. */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill());
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");   // the group is already gone
  }
}
