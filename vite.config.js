import { defineConfig } from "vite";

export default defineConfig({
  base: "/epubcc/",
  build: { rollupOptions: { input: ["index.html", "windows/index.html"] } },
  server: { host: true, port: 5174 },
  worker: { format: "es" },
});
