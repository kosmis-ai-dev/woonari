import { defineConfig } from "vite";
import { resolve } from "node:path";

/** 운아리 front 전용 포트 — 다른 프로젝트와 공유하지 않음 */
const PORT = 5178;

export default defineConfig({
  root: resolve(__dirname, "public"),
  publicDir: false,
  server: {
    host: true,
    port: PORT,
    strictPort: true,
  },
  preview: {
    host: true,
    port: PORT,
    strictPort: true,
  },
  build: {
    outDir: resolve(__dirname, "dist"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "public/index.html"),
        member: resolve(__dirname, "public/my-saju.html"),
      },
    },
  },
});
