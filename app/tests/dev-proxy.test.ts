import { expect, test } from "vitest";
import { trustedOrigin } from "../dev-proxy.ts";

test("the development proxy vouches only for its own page", () => {
  expect(trustedOrigin("http://127.0.0.1:5173")).toBe("http://127.0.0.1:4870");
  expect(trustedOrigin("http://evil.com")).toBe("http://evil.com");
  expect(trustedOrigin(undefined)).toBeUndefined();
});
