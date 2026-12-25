export const PAGE_GAP = 14;
const MAX_PICTURE_PX = 1600;
const MAX_ENLARGEMENT = 4;

/** The pages in view when the list is scrolled to `top`, and the one the reader is most likely on. */
export function visiblePages(heightOf: (page: number) => number, count: number, top: number, room: number) {
  let first = 0;
  let last = 1;
  let current = 1;
  let start = PAGE_GAP;
  for (let page = 1; page <= count && start < top + Math.max(room, 1); page++) {
    const end = start + heightOf(page);
    if (first === 0 && end > top) first = page;
    if (start <= top + room / 3) current = page;
    last = page;
    start = end + PAGE_GAP;
  }
  return { first: first || last, last, current };
}

/** How much to enlarge a part of a page, given its size in points. */
export const pictureScale = (width: number, height: number) => Math.min(MAX_ENLARGEMENT, MAX_PICTURE_PX / Math.max(width, height));
