import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { BBox, Block, Book, PageStatus, ParseProgress, SelectionInput } from "../shared/contracts.ts";
import { PAGE_GAP as GAP, visiblePages } from "./layout.ts";
import type { PdfSource } from "./pdf.ts";
import { blockAt, pickBlock, pickRegion, pickText, type Pick } from "./selection.ts";

const NEARBY = 2;
const DRAG_PX = 6;
const A4 = 842 / 595;
const ZOOMS = [0.5, 0.65, 0.8, 1, 1.25, 1.5, 2, 3];

type Props = {
  book: Book;
  pdf: PdfSource;
  progress: ParseProgress | null;
  selection: SelectionInput | null;
  /** A new object scrolls to its page, even to the same page as before. */
  target: { page: number };
  loadBlocks: (page: number) => Promise<Block[]>;
  onSelect: (selection: SelectionInput | null) => void;
  onPageChange: (page: number) => void;
  onRetry: (page: number) => void;
};

export function Reader({ book, pdf, progress, selection, target, loadBlocks, onSelect, onPageChange, onRetry }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const latestPick = useRef(0);
  const [room, setRoom] = useState(0);
  const [tall, setTall] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [ratios, setRatios] = useState<ReadonlyMap<number, number>>(new Map());
  const [view, setView] = useState({ first: target.page, last: target.page, current: target.page });
  const { current } = view;
  const [boxing, setBoxing] = useState(book.kind === "scanned");
  const [picking, setPicking] = useState<Pick | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const width = Math.max(200, Math.round((room - 2 * GAP) * zoom));
  const usual = ratios.values().next().value ?? A4;
  const heightOf = useCallback((page: number) => Math.round(width * (ratios.get(page) ?? usual)), [width, ratios, usual]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => {
      setRoom(element.clientWidth);
      setTall(element.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Scroll once per target or size change; heights learnt while scrolling must not pull the page back.
  const layout = useRef({ heightOf, current });
  useLayoutEffect(() => { layout.current = { heightOf, current }; });
  const topOf = (page: number) => {
    let top = GAP;
    for (let n = 1; n < page; n++) top += layout.current.heightOf(n) + GAP;
    return top;
  };
  useLayoutEffect(() => { scroller.current?.scrollTo({ top: topOf(target.page) - GAP }); }, [target]);
  useLayoutEffect(() => { scroller.current?.scrollTo({ top: topOf(layout.current.current) - GAP }); }, [width]);

  const look = () => {
    const element = scroller.current;
    if (!element) return;
    const now = visiblePages(heightOf, pdf.pageCount, element.scrollTop, element.clientHeight);
    if (now.first === view.first && now.last === view.last && now.current === current) return;
    setView(now);
    if (now.current !== current) onPageChange(now.current);
  };
  // Zooming and resizing change what fits without always causing a scroll.
  const lookNow = useRef(look);
  useEffect(() => { lookNow.current = look; });
  useEffect(() => {
    const frame = requestAnimationFrame(() => lookNow.current());
    return () => cancelAnimationFrame(frame);
  }, [width, room, tall, ratios]);

  const pick = async (picked: Pick | null) => {
    const turn = ++latestPick.current;
    setPicking(picked);
    setProblem(null);
    if (!picked) {
      onSelect(null);
      return;
    }
    const { needsImage, ...rest } = picked;
    try {
      const image = needsImage ? await pdf.capture(picked.page, picked.bbox) : null;
      if (turn === latestPick.current) onSelect({ ...rest, image });
    } catch {
      if (turn === latestPick.current) setProblem("截图失败，请重新选一次。");
    } finally {
      if (turn === latestPick.current) setPicking(null);
    }
  };

  const clear = useRef(() => {});
  useEffect(() => { clear.current = () => void pick(null); });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") clear.current(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const learnRatio = useCallback((page: number, ratio: number) => {
    setRatios((old) => old.get(page) === ratio ? old : new Map(old).set(page, ratio));
  }, []);

  const marked = picking ?? selection;
  const step = (by: number) => setZoom((old) => ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(old) + by))] ?? 1);
  const goTo = (page: number) => {
    if (Number.isInteger(page) && page >= 1 && page <= pdf.pageCount) scroller.current?.scrollTo({ top: topOf(page) - GAP });
  };

  return (
    <section className="reader" aria-label="教材">
      <div className="reader-bar">
        <PageField key={current} page={current} count={pdf.pageCount} onGo={goTo} />
        <span className="group">
          <button type="button" onClick={() => step(-1)} aria-label="缩小">－</button>
          <output>{Math.round(zoom * 100)}%</output>
          <button type="button" onClick={() => step(1)} aria-label="放大">＋</button>
        </span>
        {book.kind === "text" && (
          <label className="switch"><input type="checkbox" checked={boxing} onChange={(e) => setBoxing(e.target.checked)} /> 框选</label>
        )}
        <span className="hint" role="status">{problem ?? (boxing ? "点一段文字，或拖动框选" : "划线选字，或点一段文字")}</span>
      </div>
      <div className="desk" ref={scroller} onScroll={look} tabIndex={0}>
        <div className="pages" style={{ width: width + 2 * GAP }}>
          {Array.from({ length: pdf.pageCount }, (_, i) => i + 1).map((page) => (
            <div key={page} className="slot" style={{ width, height: heightOf(page) }}>
              {room > 0 || page <= 1 + NEARBY ? page >= view.first - NEARBY && page <= view.last + NEARBY && (
                <PageView page={page} width={width} pdf={pdf} status={progress?.pages[page - 1] ?? "pending"} boxing={boxing}
                  withText={book.kind === "text"} marked={marked?.page === page ? marked.bbox : null}
                  loadBlocks={loadBlocks} onRatio={learnRatio} onPick={(p) => void pick(p)} onRetry={onRetry} />
              ) : null}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function PageField({ page, count, onGo }: { page: number; count: number; onGo: (page: number) => void }) {
  const [text, setText] = useState(String(page));
  return (
    <form className="group" onSubmit={(event) => { event.preventDefault(); onGo(Number(text)); }}>
      <input aria-label="页码" inputMode="numeric" value={text} onChange={(event) => setText(event.target.value)} onFocus={(event) => event.target.select()} />
      <span>/ {count}</span>
    </form>
  );
}

type PageProps = {
  page: number; width: number; pdf: PdfSource; status: PageStatus; boxing: boolean; withText: boolean; marked: BBox | null;
  loadBlocks: (page: number) => Promise<Block[]>;
  onRatio: (page: number, ratio: number) => void;
  onPick: (pick: Pick | null) => void;
  onRetry: (page: number) => void;
};

const place = ([x0, y0, x1, y1]: BBox) =>
  ({ left: `${x0 * 100}%`, top: `${y0 * 100}%`, width: `${(x1 - x0) * 100}%`, height: `${(y1 - y0) * 100}%` });

function PageView({ page, width, pdf, status, boxing, withText, marked, loadBlocks, onRatio, onPick, onRetry }: PageProps) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [failed, setFailed] = useState(false);
  const [unread, setUnread] = useState(false);
  const [round, setRound] = useState(0);
  const [hovered, setHovered] = useState<Block | null>(null);
  const [drag, setDrag] = useState<{ from: [number, number]; to: [number, number]; moved: boolean } | null>(null);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const stop = new AbortController();
    const draw = async () => {
      const size = await pdf.size(page);
      if (stop.signal.aborted) return;
      onRatio(page, size.height / size.width);
      await pdf.render(page, element, width, stop.signal);
      if (withText && words.current) await pdf.textLayer(page, words.current, width, stop.signal);
    };
    draw().then(() => { if (!stop.signal.aborted) setFailed(false); }, () => { if (!stop.signal.aborted) setFailed(true); });
    return () => {
      stop.abort();
      element.width = 0;
    };
  }, [pdf, page, width, withText, onRatio]);

  useEffect(() => {
    if (status !== "done") return;
    let wanted = true;
    loadBlocks(page).then((found) => {
      if (!wanted) return;
      setBlocks(found);
      setUnread(false);
    }, () => { if (wanted) setUnread(true); });
    return () => { wanted = false; };
  }, [status, page, loadBlocks, round]);

  const pointOf = (event: PointerEvent): [number, number] => {
    const box = root.current!.getBoundingClientRect();
    const unit = (value: number) => Math.min(1, Math.max(0, value));
    return [unit((event.clientX - box.left) / box.width), unit((event.clientY - box.top) / box.height)];
  };
  const boxOf = ({ from, to }: { from: [number, number]; to: [number, number] }): BBox =>
    [Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.max(from[0], to[0]), Math.max(from[1], to[1])];

  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary || (event.target as Element).closest("button")) return;
    const point = pointOf(event);
    if (boxing) {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      window.getSelection()?.removeAllRanges();
    }
    setDrag({ from: point, to: point, moved: false });
  };
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const point = pointOf(event);
    if (!drag) {
      setHovered(blockAt(blocks, ...point));
      return;
    }
    const box = event.currentTarget.getBoundingClientRect();
    const far = Math.hypot((point[0] - drag.from[0]) * box.width, (point[1] - drag.from[1]) * box.height) > DRAG_PX;
    setHovered(null);
    setDrag({ ...drag, to: point, moved: drag.moved || far });
  };
  const onUp = () => {
    if (!drag) return;
    setDrag(null);
    if (drag.moved) {
      onPick(boxing ? pickRegion(page, boxOf(drag), blocks) : markedWords());
      return;
    }
    const block = blockAt(blocks, ...drag.from);
    onPick(block && pickBlock(block));
  };

  /** The words marked with the mouse, limited to this page. */
  const markedWords = (): Pick | null => {
    const chosen = window.getSelection();
    if (!chosen || chosen.isCollapsed || !chosen.rangeCount || !root.current || !words.current?.contains(chosen.anchorNode)) return null;
    const range = chosen.getRangeAt(0);
    if (!words.current.contains(range.endContainer)) range.setEnd(words.current, words.current.childNodes.length);
    const page0 = root.current.getBoundingClientRect();
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    const text = range.toString();
    if (!rects.length || !text.trim()) return null;
    const x = (value: number) => Math.min(1, Math.max(0, (value - page0.left) / page0.width));
    const y = (value: number) => Math.min(1, Math.max(0, (value - page0.top) / page0.height));
    return pickText(page, text, [
      x(Math.min(...rects.map((r) => r.left))), y(Math.min(...rects.map((r) => r.top))),
      x(Math.max(...rects.map((r) => r.right))), y(Math.max(...rects.map((r) => r.bottom)))], blocks);
  };

  return (
    <div ref={root} className={boxing ? "page boxing" : "page"} role="group" aria-label={`第 ${page} 页`}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => setDrag(null)} onPointerLeave={() => setHovered(null)}>
      <canvas ref={canvas} />
      {blocks.filter((block) => block.type !== "margin").map((block) => (
        <div key={block.id} data-block={block.id} className={hovered?.id === block.id ? "block hovered" : "block"} style={place(block.bbox)} />
      ))}
      {marked && !drag?.moved && <div className="marker" style={place(marked)} />}
      {drag?.moved && boxing && <div className="lasso" style={place(boxOf(drag))} />}
      {withText && <div ref={words} className="textLayer" />}
      {failed && <p className="page-note">这一页显示不出来。</p>}
      {unread && <button type="button" className="page-note" onClick={() => setRound((n) => n + 1)}>重新读取这一页的文字</button>}
      {status === "failed" && <button type="button" className="page-note" onClick={() => onRetry(page)}>重新解析这一页</button>}
    </div>
  );
}
