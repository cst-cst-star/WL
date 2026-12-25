// Stands in for `mineru-kit parse <pdf> -o <file> -p 11-20 --tier standard -f middle_json`. FAKE_MINERU picks what happens.
import fs from "node:fs";

const args = process.argv.slice(2);
const output = args[args.indexOf("-o") + 1]!;
const [first, last] = args[args.indexOf("-p") + 1]!.split("-").map(Number) as [number, number];
const mode = process.env.FAKE_MINERU ?? "ok";
const page = (page_idx: number) => ({
  page_idx, blocks: [{ type: "text", index: 0, bbox: [0, 0, 1, 1], content: [{ type: "text", content: JSON.stringify(args) }] }],
});

if (mode === "ok") {
  const pages = Array.from({ length: last - first + 1 }, (_, i) => page(first - 1 + i));
  fs.writeFileSync(output, JSON.stringify({ schema: "docvortex.middle", schema_version: "2.0", pages }));
} else if (mode === "hang") {
  fs.writeFileSync(process.env.FAKE_PID_FILE!, String(process.pid));
  setInterval(() => {}, 1000);
} else if (mode === "bad-json") {
  fs.writeFileSync(output, "{");
} else if (mode !== "silent") {
  console.error(`Traceback\n${mode}`);
  process.exitCode = 1;
}
