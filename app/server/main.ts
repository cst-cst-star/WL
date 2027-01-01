import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import { mineruParser } from "./adapters/mineru.ts";
import { piClient } from "./adapters/pi.ts";
import { Workspaces } from "./adapters/workspace.ts";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { WlError } from "./errors.ts";
import { createApp, PORT } from "./http/app.ts";
import { ShelfStore } from "./library/shelf.ts";
import { LibraryStore } from "./library/store.ts";
import { consoleLog } from "./log.ts";
import { NoteFolderService } from "./notes/folder-service.ts";
import { NotesService } from "./notes/service.ts";
import { NoteLinks } from "./notes/store.ts";
import { pageParser } from "./parsing/page-parser.ts";
import { ParseQueue } from "./parsing/queue.ts";
import { StudyService } from "./study/service.ts";
import { StudyStore } from "./study/store.ts";

const webDir = fileURLToPath(new URL("../dist", import.meta.url));

function main(): void {
  const config = loadConfig(process.env);
  if (!fs.existsSync(path.join(webDir, "index.html"))) {
    throw new WlError("resource", "web_missing", "界面还没有构建，请用 npm start 启动。");
  }
  const models = piClient({ accountFile: path.join(config.dataDir, "account.json"), provider: config.provider, model: config.model, log: consoleLog });
  const db = openDb(path.join(config.dataDir, "wl.db"));
  const library = new LibraryStore(db);
  const mineru = mineruParser({ command: config.mineruCommand, workDir: path.join(config.dataDir, "tmp") });
  const queue = new ParseQueue({ db, library, parser: pageParser(mineru, (book) => library.bookFile(book.id)), log: consoleLog });
  const workspaces = new Workspaces(path.join(config.dataDir, "workspaces"), path.join(config.dataDir, "file-versions"));
  const links = new NoteLinks(db);
  const study = new StudyService({
    workspaces,
    store: new StudyStore(db, path.join(config.dataDir, "selections")), library, models, log: consoleLog,
    blocks: (bookId, first, last) => queue.blocks(bookId, first, last),
  });
  const app = createApp({ library, shelf: new ShelfStore(db), queue, models, study, notes: new NotesService({ library, workspaces, links }),
    folder: new NoteFolderService({ library, workspaces, links, dataDir: config.dataDir }), files: workspaces, log: consoleLog, webDir });

  const server: ServerType = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: PORT }, () => {
    queue.start();   // only now: a second WL that could not take the port must not touch the first one's pages
    console.log(`WL 已启动：http://127.0.0.1:${PORT} （按 Ctrl+C 退出）`);
  });
  server.on("error", (error: NodeJS.ErrnoException) => {
    db.close();
    exitWith(error.code === "EADDRINUSE" ? `端口 ${PORT} 已被占用，WL 可能已经在运行。` : `启动失败：${error.message}`);
  });

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    server.close();
    if ("closeAllConnections" in server) server.closeAllConnections();
    await Promise.all([queue.stop(), study.stopAll()]);
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void close());
  process.on("SIGTERM", () => void close());
}

function exitWith(message: string): never {
  console.error(message);
  process.exit(1);
}

try {
  main();
} catch (error) {
  if (error instanceof WlError) exitWith(error.message);
  throw error;
}
