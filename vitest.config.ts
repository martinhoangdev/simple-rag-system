import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Unit tests run without Docker; integration tests need `docker compose up -d`;
// web tests render React components in jsdom.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["src/**/*.test.ts"],
          exclude: ["src/**/*.int.test.ts", "src/web/**"],
        },
      },
      {
        test: {
          name: "int",
          include: ["src/**/*.int.test.ts"],
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      {
        plugins: [react()],
        test: {
          name: "web",
          include: ["src/web/**/*.test.{ts,tsx}"],
          environment: "jsdom",
          setupFiles: ["src/web/test-setup.ts"],
        },
      },
    ],
  },
});
