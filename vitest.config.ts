import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

/**
 * Il pacchetto `obsidian` è di soli tipi: non ha un entry point eseguibile, quindi qualunque
 * test che importi il plugin fallisce in risoluzione prima ancora di partire. L'alias lo
 * sostituisce con un doppio vero, solo qui: il build di produzione passa da
 * `esbuild.config.mjs`, che marca `obsidian` come esterno e non vede questo file.
 */
export default defineConfig({
  resolve: {
    alias: {
      obsidian: fileURLToPath(new URL("./src/__doppi__/obsidian.ts", import.meta.url)),
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
