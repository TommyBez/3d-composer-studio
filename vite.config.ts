import react from "@vitejs/plugin-react"
import { defineConfig, loadEnv } from "vite"
import { studioApi } from "./server/api.ts"

export default defineConfig(({ mode }) => ({
  // A separate optimizer cache and no live gateway credits in browser tests.
  cacheDir: mode === "test" ? "node_modules/.vite-e2e" : undefined,
  plugins: [
    react(),
    studioApi(
      mode === "test" ? "" : (loadEnv(mode, process.cwd(), "AI_GATEWAY_API_KEY").AI_GATEWAY_API_KEY ?? ""),
    ),
  ],
  server: { fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.models/**"] } },
  optimizeDeps: {
    include: ["signalsmith-stretch", "pitchy", "three", "lucide-react", "react-dom/client", "mediabunny"],
  },
  build: {
    target: "es2023",
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "scene-core", test: /three[\\/]build[\\/]three\.core\.js$/, priority: 20 },
            { name: "scene-renderer", test: /node_modules[\\/]three[\\/]/, priority: 10 },
            { name: "interface", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: "project-format", test: /node_modules[\\/]zod[\\/]/ },
          ],
        },
      },
    },
  },
}))
