import { defineConfig, loadEnv, type Plugin } from "vite";

// Dev only: mounts the same handler that Vercel runs for /api/generate. Binds 127.0.0.1 only.
function apiPlugin(): Plugin {
  return {
    name: "dev-api",
    configureServer(server) {
      const env = loadEnv("development", process.cwd(), "");
      for (const [k, v] of Object.entries(env)) if (process.env[k] === undefined) process.env[k] = v;
      server.middlewares.use("/api/generate", async (req, res) => {
        try {
          const mod = await server.ssrLoadModule("/api/generate.ts");
          await mod.default(req, res);
        } catch (e) {
          server.config.logger.error(String((e as Error)?.message ?? e));
          if (!res.headersSent) res.statusCode = 500;
          res.end();
        }
      });
    },
  };
}

export const DEV_HOST = "127.0.0.1";

export default defineConfig({
  plugins: [apiPlugin()],
  server: { host: DEV_HOST, port: 5173, strictPort: true },
  preview: { host: DEV_HOST, port: 4173, strictPort: true },
  build: { outDir: "dist", sourcemap: false },
});
