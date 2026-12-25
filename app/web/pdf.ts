import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { BBox } from "../shared/contracts.ts";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const MAX_PICTURE_PX = 1600;
const MAX_CANVAS_PX = 16_000_000;

/** The PDF as the reader needs it. Drawing stops when `signal` aborts. */
export interface PdfSource {
  readonly pageCount: number;
  size: (page: number) => Promise<{ width: number; height: number }>;
  render: (page: number, canvas: HTMLCanvasElement, cssWidth: number, signal: AbortSignal) => Promise<void>;
  textLayer: (page: number, container: HTMLElement, cssWidth: number, signal: AbortSignal) => Promise<void>;
  /** A PNG data URL of part of a page. */
  capture: (page: number, box: BBox) => Promise<string>;
  close: () => Promise<void>;
}

export async function openPdf(url: string): Promise<PdfSource> {
  const task = pdfjs.getDocument({
    url, disableAutoFetch: true, disableStream: true, verbosity: pdfjs.VerbosityLevel.ERRORS,
    cMapUrl: "/pdfjs/cmaps/", standardFontDataUrl: "/pdfjs/standard_fonts/", wasmUrl: "/pdfjs/wasm/", iccUrl: "/pdfjs/iccs/",
  });
  const pdf = await task.promise;
  const natural = async (number: number) => {
    const page = await pdf.getPage(number);
    return { page, viewport: page.getViewport({ scale: 1 }) };
  };
  return {
    pageCount: pdf.numPages,

    async size(number) {
      const { viewport } = await natural(number);
      return { width: viewport.width, height: viewport.height };
    },

    async render(number, canvas, cssWidth, signal) {
      const { page, viewport: full } = await natural(number);
      if (signal.aborted) return;
      const wanted = (cssWidth * window.devicePixelRatio) / full.width;
      const scale = Math.min(wanted, Math.sqrt(MAX_CANVAS_PX / (full.width * full.height)));
      const viewport = page.getViewport({ scale });
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const drawing = page.render({ canvas, viewport });
      const cancel = () => drawing.cancel();
      signal.addEventListener("abort", cancel, { once: true });
      try {
        await drawing.promise;
      } catch (error) {
        if (!(error instanceof pdfjs.RenderingCancelledException)) throw error;
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },

    async textLayer(number, container, cssWidth, signal) {
      const { page, viewport: full } = await natural(number);
      if (signal.aborted) return;
      const viewport = page.getViewport({ scale: cssWidth / full.width });
      container.replaceChildren();
      container.style.setProperty("--total-scale-factor", String(viewport.scale));
      const layer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container, viewport });
      signal.addEventListener("abort", () => layer.cancel(), { once: true });
      await layer.render().catch((error: unknown) => { if (!signal.aborted) throw error; });
    },

    async capture(number, [x0, y0, x1, y1]) {
      const { page, viewport: full } = await natural(number);
      const width = (x1 - x0) * full.width;
      const height = (y1 - y0) * full.height;
      const scale = Math.min(4, MAX_PICTURE_PX / Math.max(width, height));
      const viewport = page.getViewport({ scale, offsetX: -x0 * full.width * scale, offsetY: -y0 * full.height * scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      await page.render({ canvas, viewport }).promise;
      const url = canvas.toDataURL("image/png");
      canvas.width = 0;   // frees the memory now instead of at the next garbage collection
      return url;
    },

    close: () => task.destroy(),
  };
}
