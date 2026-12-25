import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The server accepts only its own address, so the development server passes requests on under that address.
const SERVER = { target: "http://127.0.0.1:4870", changeOrigin: true, headers: { origin: "http://127.0.0.1:4870" } };

export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5173, proxy: { "/api": SERVER, "/pdfjs": SERVER } },
  test: { include: ["tests/**/*.test.{ts,tsx}"], environment: "node" },
});
