import react from "@vitejs/plugin-react";
import type { ProxyOptions } from "vite";
import { defineConfig } from "vitest/config";
import { SERVER, trustedOrigin } from "./dev-proxy.ts";

const toServer: ProxyOptions = {
  target: SERVER, changeOrigin: true,
  configure: (proxy) => {
    proxy.on("proxyReq", (request, incoming) => {
      const origin = trustedOrigin(incoming.headers.origin);
      if (origin !== undefined) request.setHeader("origin", origin);
    });
  },
};

export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5173, strictPort: true, proxy: { "/api": toServer, "/pdfjs": toServer } },
  test: { include: ["tests/**/*.test.{ts,tsx}"], environment: "node" },
});
