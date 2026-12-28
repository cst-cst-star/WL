import { Hono } from "hono";
import { z } from "zod";
import { NoteChange, SaveNote } from "../../shared/contracts.ts";
import type { NotesService } from "../notes/service.ts";
import { readBody } from "./respond.ts";

const NewName = z.object({ to: z.string() });

export function noteRoutes({ notes }: { notes: NotesService }): Hono {
  return new Hono()
    .get("/books/:id/notes", (c) => c.json(notes.list(c.req.param("id"))))
    .get("/books/:id/notes/:name", (c) => c.json(notes.read(c.req.param("id"), c.req.param("name"))))
    .put("/books/:id/notes/:name", async (c) => c.json(notes.save(c.req.param("id"), c.req.param("name"), await readBody(c, SaveNote))))
    .delete("/books/:id/notes/:name", (c) => {
      notes.remove(c.req.param("id"), c.req.param("name"));
      return c.body(null, 204);
    })
    .post("/books/:id/notes/:name/rename", async (c) => c.json(notes.rename(c.req.param("id"), c.req.param("name"), (await readBody(c, NewName)).to)))
    .post("/books/:id/notes/:name/undo", async (c) => {
      notes.undo(c.req.param("id"), c.req.param("name"), await readBody(c, NoteChange));
      return c.body(null, 204);
    })
    .post("/books/:id/notes/:name/redo", async (c) => {
      notes.redo(c.req.param("id"), c.req.param("name"), await readBody(c, NoteChange));
      return c.body(null, 204);
    });
}
