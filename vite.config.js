import { defineConfig } from "vite";

export default defineConfig({
  // The same build must work at the custom domain root and the Pages project path.
  base: "./",
  build: { rollupOptions: { input: ["index.html", "windows/index.html"] } },
  server: { host: true, port: 5174 },
  worker: { format: "es" },
});
