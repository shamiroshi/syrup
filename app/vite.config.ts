import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { localHeliusRpcUrl } from "./helius-local.mjs";

export default defineConfig(({ command }) => {
  // Local `vite` / `vite preview` only. Production builds never bake the Helius key.
  const localRpc = command === "serve" ? localHeliusRpcUrl() : null;

  return {
    plugins: [
      react(),
      nodePolyfills({
        globals: { Buffer: true, global: true, process: true },
      }),
    ],
    define: {
      "process.env": {},
      ...(localRpc
        ? { "import.meta.env.VITE_RPC_URL": JSON.stringify(localRpc) }
        : {}),
    },
  };
});
