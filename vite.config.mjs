import { fileURLToPath } from "node:url";
import { studioSettingsPlugin } from "./sdk/standalone-settings-server.js";
import { defineConfig } from "vitest/config";
import { nativeBridge } from "./dev/bridge.mjs";

const privateFolders = ["**/.studio-blog/**", "**/.cache/**", "**/native/target/**"];

export default defineConfig(({ mode }) => ({
  plugins: [studioSettingsPlugin("blog"), ...(mode === "native" ? [nativeBridge()] : [])],
  resolve: { alias: { "@zicode/studio-sdk": fileURLToPath(new URL("./sdk/dev.ts", import.meta.url)) } },
  optimizeDeps: { entries: ["index.html"] },
  server: {
    host: "127.0.0.1", port: mode === "native" ? 5181 : 5191, strictPort: true, cors: false,
    // The temporary Vite editor must neither serve nor watch the persistent workspace.
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", ...privateFolders] },
    watch: { ignored: privateFolders },
  },
  build: { target: "es2022", sourcemap: true },
  test: {
    // Never collect tests from a managed or linked blog's content tree.
    include: mode === "acceptance" ? ["scripts/acceptance/check.mjs"] :
      ["src/**/*.test.{ts,tsx}", "standalone/ui/**/*.test.{ts,tsx}"],
    environment: "jsdom",
    maxWorkers: 3,
    minWorkers: 1,
    poolOptions: { forks: { execArgv: Number(process.versions.node.split(".")[0]) >= 25 ? ["--no-experimental-webstorage"] : [] } },
  },
}));
