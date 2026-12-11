import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:3001",
    },
  },
  build: {
    outDir: "../web-dist",
    emptyOutDir: true,
  },
});
