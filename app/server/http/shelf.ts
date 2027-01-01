import { Hono, type Context } from "hono";
import { z } from "zod";
import { FolderName } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";
import type { ShelfStore } from "../library/shelf.ts";
import { readBody } from "./respond.ts";

const NameBody = z.object({ name: z.string() });
const MoveBody = z.object({ folderId: z.string().nullable() });

export function shelfRoutes({ shelf }: { shelf: ShelfStore }): Hono {
  return new Hono()
    .get("/shelf", (c) => c.json(shelf.shelf()))
    .post("/folders", async (c) => c.json(shelf.addFolder(await readName(c)), 201))
    .put("/folders/:id", async (c) => c.json(shelf.renameFolder(c.req.param("id"), await readName(c))))
    .delete("/folders/:id", (c) => {
      shelf.removeFolder(c.req.param("id"));
      return c.body(null, 204);
    })
    .put("/books/:id/folder", async (c) => {
      shelf.moveBook(c.req.param("id"), (await readBody(c, MoveBody)).folderId);
      return c.body(null, 204);
    });
}

/** A name that breaks the rule is answered with the rule, not with "bad request". */
async function readName(c: Context): Promise<string> {
  const parsed = FolderName.safeParse((await readBody(c, NameBody)).name);
  if (!parsed.success) throw new WlError("data", "bad_folder_name", "文件夹的名称要有 1 到 60 个字。", { cause: parsed.error });
  return parsed.data;
}
