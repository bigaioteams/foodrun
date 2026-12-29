import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const apiBase = env.FOODRUN_API_BASE || "https://woolix.net";
  const apiKey = env.FOODRUN_API_KEY || "";

  return {
    server: {
      proxy: apiKey
        ? {
            "/api": {
              target: apiBase,
              changeOrigin: true,
              rewrite: (p) => p.replace(/^\/api/, ""),
              configure: (proxy) => {
                proxy.on("proxyReq", (proxyReq) => {
                  proxyReq.setHeader("Authorization", `Bearer ${apiKey}`);
                });
              },
            },
          }
        : {},
    },
  };
});