import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { nativeBridge } from "./dev/bridge.mjs";

export default defineConfig(({ mode }) => ({
  plugins: mode === "native" ? [nativeBridge()] : [],
  resolve: { alias: { "@zicode/studio-sdk": fileURLToPath(new URL("./sdk/dev.ts", import.meta.url)) } },
  server: { host: "127.0.0.1", port: mode === "native" ? 5181 : 5191, strictPort: true, cors: false },
  build: { sourcemap: true },
  test: {
    ...(mode === "acceptance" && { include: ["scripts/acceptance/check.mjs"] }),
    environment: "jsdom",
    maxWorkers: 3,
    minWorkers: 1,
    poolOptions: { forks: { execArgv: Number(process.versions.node.split(".")[0]) >= 25 ? ["--no-experimental-webstorage"] : [] } },
  },
}));
