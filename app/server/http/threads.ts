import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { BookSetting, NewSide, Question } from "../../shared/contracts.ts";
import type { StudyService } from "../study/service.ts";
import { readBody } from "./respond.ts";

export function threadRoutes({ study }: { study: StudyService }): Hono {
  return new Hono()
    .get("/books/:id/setting", (c) => c.json(study.setting(c.req.param("id"))))
    .put("/books/:id/setting", async (c) => {
      study.saveSetting(c.req.param("id"), await readBody(c, BookSetting));
      return c.body(null, 204);
    })
    .get("/sections/:id/threads", (c) => c.json({ main: study.mainThread(c.req.param("id")) }))
    .post("/sections/:id/sides", async (c) => c.json(study.openSide(c.req.param("id"), await readBody(c, NewSide)), 201))
    .get("/sections/:id/questions", (c) => c.json(study.questions(c.req.param("id"))))
    .get("/threads/:id", (c) => c.json(study.thread(c.req.param("id"))))
    .get("/threads/:id/events", (c) => {
      const id = c.req.param("id");
      study.messages(id);   // an unknown thread must fail as a normal answer, not inside the stream
      return streamSSE(c, async (stream) => {
        let written: Promise<unknown> = Promise.resolve();
        const leave = study.subscribe(id, (event) => { written = written.then(() => stream.writeSSE({ data: JSON.stringify(event) })); });
        await new Promise<void>((resolve) => { stream.onAbort(resolve); });
        leave();
        await written;
      });
    })
    .post("/threads/:id/messages", async (c) => c.json(study.send(c.req.param("id"), await readBody(c, Question)), 202))
    .post("/threads/:id/stop", async (c) => {
      await study.stop(c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/messages/:id/retry", (c) => {
      study.retry(c.req.param("id"));
      return c.body(null, 204);
    })
    .get("/selections/:id/image", (c) => c.body(new Uint8Array(study.selectionImage(c.req.param("id"))), 200, {
      "content-type": "image/png", "cache-control": "private, max-age=31536000, immutable",
    }));
}
