import { Hono } from "hono";
import { z } from "zod";
import { AdoptNote, SendNote, TakeNote } from "../../shared/contracts.ts";
import type { NoteFolderService } from "../notes/folder-service.ts";
import { check, readBody } from "./respond.ts";

const Chosen = z.object({ folder: z.string().nullable() });

export function noteFolderRoutes({ folder }: { folder: NoteFolderService }): Hono {
  return new Hono()
    .put("/note-folder", async (c) => {
      await folder.setFolder((await readBody(c, Chosen)).folder);
      return c.body(null, 204);
    })
    .get("/note-folder/files", async (c) => c.json(await folder.find(c.req.query("words") ?? "")))
    .get("/note-folder/file", async (c) => c.json(await folder.there(check(z.string(), c.req.query("path")))))
    .get("/books/:id/note-links", async (c) => c.json(await folder.view(c.req.param("id"))))
    .post("/books/:id/notes/:name/send", async (c) => {
      await folder.send(c.req.param("id"), c.req.param("name"), await readBody(c, SendNote));
      return c.body(null, 204);
    })
    .post("/books/:id/notes/:name/adopt", async (c) => {
      await folder.adopt(c.req.param("id"), c.req.param("name"), await readBody(c, AdoptNote));
      return c.body(null, 204);
    })
    .post("/books/:id/notes-taken", async (c) => c.json(await folder.take(c.req.param("id"), await readBody(c, TakeNote))));
}
