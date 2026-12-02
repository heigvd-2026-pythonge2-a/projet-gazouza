/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { resolveVersion } from "./src/appVersion.ts";

// The version shown in the app: the git tag of a release (PSICE_VERSION, see build.ps1), else the
// version of package.json with "-dev" (#363).
const fileVersion = (JSON.parse(readFileSync("./package.json", "utf-8")) as { version: string })
  .version;
const version = resolveVersion(process.env.PSICE_VERSION, fileVersion);

// In development, /api calls are forwarded to the FastAPI backend (uvicorn, port 8000).
export default defineConfig({
  plugins: [react()],
  define: { __PSICE_VERSION__: JSON.stringify(version) },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8000",
    },
  },
  build: {
    chunkSizeWarningLimit: 1000,
  },
  test: {
    // A simulated browser (DOM, events), so that components can be rendered in the tests.
    environment: "jsdom",
    pool: "vmThreads",
    setupFiles: ["./src/test/setup.ts"],
    // Used by `pnpm test:coverage` only (CI runs it): below a threshold, the command fails.
    coverage: {
      // A little under the rates measured when they were set, so that a PR fails only if it
      // lowers the coverage noticeably. The pure logic of src/store/ is held higher. Raise them
      // when the coverage goes up, never lower them to pass.
      thresholds: {
        lines: 91,
        statements: 89,
        functions: 90,
        branches: 81,
        "src/store/**": { lines: 95, statements: 95, functions: 95, branches: 85 },
      },
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/*.test.{ts,tsx}",
        "src/test/**",
        "src/api/schema.gen.ts",
        "src/vite-env.d.ts",
      ],
      reporter: ["text", "text-summary", "html", "json-summary"],
    },
  },
});
