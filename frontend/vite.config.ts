import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": process.env.FALLLINE_API ?? "http://127.0.0.1:8317" } },
  // The workers are loaded as modules, and satellite.js waits for a module while it loads.
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 6000 },
});
