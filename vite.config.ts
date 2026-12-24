import react from "@vitejs/plugin-react"
import { defineConfig, loadEnv, type Plugin } from "vite"
import { studioApi } from "./server/api.ts"

// Files of the first screen that the browser would discover late: the renderer,
// behind a dynamic import, and the interface font, behind the first layout.
function preload(): Plugin {
  return {
    name: "preload",
    transformIndexHtml(html, { bundle = {} }) {
      const needed = new Set<string>()
      function add(name: string) {
        if (needed.has(name)) return
        needed.add(name)
        const file = bundle[name]
        if (file?.type === "chunk") file.imports.forEach(add)
      }
      for (const file of Object.values(bundle)) {
        if (file.type === "chunk" && file.facadeModuleId?.endsWith("/src/scene/view.ts")) add(file.fileName)
        if (/manrope-latin-wght-.*\.woff2$/.test(file.fileName)) add(file.fileName)
      }
      return [...needed]
        .map((name) => "/" + name)
        .filter((href) => !html.includes(href))
        .map((href) => ({
          tag: "link",
          attrs: href.endsWith(".js")
            ? { rel: "modulepreload", crossorigin: true, href }
            : { rel: "preload", as: "font", type: "font/woff2", crossorigin: true, href },
          injectTo: "head",
        }))
    },
  }
}

export default defineConfig(({ mode }) => ({
  // A separate optimizer cache and no live gateway credits in browser tests.
  cacheDir: mode === "test" ? "node_modules/.vite-e2e" : undefined,
  plugins: [
    react(),
    preload(),
    studioApi(
      mode === "test" ? "" : (loadEnv(mode, process.cwd(), "AI_GATEWAY_API_KEY").AI_GATEWAY_API_KEY ?? ""),
    ),
  ],
  server: { fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.models/**"] } },
  optimizeDeps: {
    include: ["pitchy", "lucide-react", "react-dom/client", "mediabunny", "@mediabunny/mp3-encoder"],
  },
  build: {
    target: "es2023",
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "interface", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: "project-format", test: /node_modules[\\/]zod[\\/]/ },
            // What the first screen shares with the windows would otherwise
            // arrive in dozens of tiny files.
            { name: "studio", tags: ["$initial"] },
          ],
        },
      },
    },
  },
}))
