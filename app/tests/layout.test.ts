import { expect, test } from "vitest";
import { pictureScale, visiblePages } from "../web/layout.ts";

const heightOf = () => 100;   // pages are 114 px apart, the first starts at 14

test.each([
  [0, 200, { first: 1, last: 2, current: 1 }],
  [120, 600, { first: 2, last: 7, current: 3 }],
  [14 + 114 * 9, 500, { first: 10, last: 10, current: 10 }],
])("scrolled to %i with %i px of room", (top, room, expected) => {
  expect(visiblePages(heightOf, 10, top, room)).toEqual(expected);
});

test("a picture's longest side never passes 1600 px, and small parts are enlarged at most four times", () => {
  for (const [width, height] of [[600, 800], [1200, 100], [90, 2000]] as const) {
    expect(Math.max(width, height) * pictureScale(width, height)).toBeLessThanOrEqual(1600);
  }
  expect(pictureScale(600, 800)).toBe(2);
  expect(pictureScale(50, 20)).toBe(4);
});
