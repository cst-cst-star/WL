import { Hono } from "hono";
import { z } from "zod";
import { FolderName } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";
import type { ShelfStore } from "../library/shelf.ts";
import { readBody } from "./respond.ts";

const NameBody = z.object({ name: z.string() });
const RenameBody = z.object({ name: z.string(), seen: z.string() });
const RemoveBody = z.object({ name: z.string(), bookIds: z.array(z.string()) });
const MoveBody = z.object({ folderId: z.string().nullable(), seen: z.string().nullable() });

export function shelfRoutes({ shelf }: { shelf: ShelfStore }): Hono {
  return new Hono()
    .get("/shelf", (c) => c.json(shelf.shelf()))
    .post("/folders", async (c) => c.json(shelf.addFolder(checkName((await readBody(c, NameBody)).name)), 201))
    .put("/folders/:id", async (c) => {
      const { name, seen } = await readBody(c, RenameBody);
      return c.json(shelf.renameFolder(c.req.param("id"), checkName(name), seen));
    })
    .delete("/folders/:id", async (c) => {
      shelf.removeFolder(c.req.param("id"), await readBody(c, RemoveBody));
      return c.body(null, 204);
    })
    .put("/books/:id/folder", async (c) => {
      const { folderId, seen } = await readBody(c, MoveBody);
      shelf.moveBook(c.req.param("id"), folderId, seen);
      return c.body(null, 204);
    });
}

/** A name that breaks the rule is answered with the rule, not with "bad request". */
function checkName(name: string): string {
  const parsed = FolderName.safeParse(name);
  if (!parsed.success) throw new WlError("data", "bad_folder_name", "文件夹的名称要有 1 到 60 个字。", { cause: parsed.error });
  return parsed.data;
}
