/** Builds small PDF files for tests, so no copyrighted book is needed. */
export type FakePage = { lines: string[] } | { image: true };
export type FakeBookmark = { title: string; page: number; children?: FakeBookmark[] };

export const PAGE_WIDTH = 600;
export const PAGE_HEIGHT = 800;

const utf16 = (text: string) => `<FEFF${Buffer.from(text, "utf16le").swap16().toString("hex")}>`;
const literal = (text: string) => `(${text.replace(/[\\()]/g, "\\$&")})`;

/** Lines are drawn at x=60 in 12 pt Helvetica, 14 pt apart, the first baseline 100 pt from the top. "" leaves a gap. */
export function makePdf(pages: FakePage[], bookmarks: FakeBookmark[] = []): Buffer {
  const objects: string[] = [];
  const reserve = () => objects.push("");
  const set = (id: number, body: string) => { objects[id - 1] = body; };
  const stream = (dict: string, data: string) => `<< ${dict} /Length ${data.length} >>\nstream\n${data}\nendstream`;

  const catalog = reserve();
  const tree = reserve();
  const font = reserve();
  const image = reserve();
  set(font, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  set(image, stream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8", "x"));

  const pageIds = pages.map((page) => {
    const content = reserve();
    const id = reserve();
    const drawing = "image" in page
      ? `q ${PAGE_WIDTH} 0 0 ${PAGE_HEIGHT} 0 0 cm /Im0 Do Q`
      : page.lines.map((line, i) => line && `BT /F1 12 Tf 60 ${PAGE_HEIGHT - 100 - i * 14} Td ${literal(line)} Tj ET`).join("\n");
    set(content, stream("", drawing));
    set(id, `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Contents ${content} 0 R `
      + `/Resources << /Font << /F1 ${font} 0 R >> /XObject << /Im0 ${image} 0 R >> >> >>`);
    return id;
  });
  set(tree, `<< /Type /Pages /Count ${pages.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`);

  const addLevel = (items: FakeBookmark[], parent: number): { first: number; last: number } => {
    const ids = items.map(() => reserve());
    items.forEach((item, i) => {
      const id = ids[i]!;
      const kids = item.children?.length ? addLevel(item.children, id) : null;
      set(id, `<< /Title ${utf16(item.title)} /Parent ${parent} 0 R /Dest [${pageIds[item.page - 1] ?? 9999} 0 R /Fit]`
        + (i > 0 ? ` /Prev ${ids[i - 1]} 0 R` : "") + (i < ids.length - 1 ? ` /Next ${ids[i + 1]} 0 R` : "")
        + (kids ? ` /First ${kids.first} 0 R /Last ${kids.last} 0 R /Count 1` : "") + " >>");
    });
    return { first: ids[0]!, last: ids.at(-1)! };
  };
  let outline = "";
  if (bookmarks.length) {
    const root = reserve();
    const { first, last } = addLevel(bookmarks, root);
    set(root, `<< /Type /Outlines /First ${first} 0 R /Last ${last} 0 R >>`);
    outline = ` /Outlines ${root} 0 R`;
  }
  set(catalog, `<< /Type /Catalog /Pages ${tree} 0 R${outline} >>`);

  let file = "%PDF-1.7\n";
  const offsets = objects.map((body, i) => {
    const offset = file.length;
    file += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
    + offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")
    + `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(file, "latin1");
}
