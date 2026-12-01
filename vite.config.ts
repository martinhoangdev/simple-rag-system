import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Vite serves the UI and proxies /api to Hono, so the browser stays same-origin (AGENTS.md).
export default defineConfig({
  root: "src/web",
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // Trailing slash: the proxy matches by prefix, and "/api" alone would also capture the
    // source modules /api.ts and /api-provider.tsx, leaving a blank page.
    proxy: { "/api/": "http://127.0.0.1:3000" },
  },
  build: { outDir: "../../dist/web", emptyOutDir: true },
});
