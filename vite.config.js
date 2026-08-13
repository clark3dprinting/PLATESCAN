import { defineConfig } from "vite";

export default defineConfig({
  server: {
    port: 5173,
    open: true,
    proxy: {
      "/api/local-alpr": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
        rewrite: () => "/v1/plate-reader",
      },
      "/api/local-health": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
        rewrite: () => "/health",
      },
      "/api/plate-reader": {
        target: "https://api.platerecognizer.com",
        changeOrigin: true,
        rewrite: () => "/v1/plate-reader/",
      },
    },
  },
});
