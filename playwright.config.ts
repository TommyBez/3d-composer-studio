import { defineConfig } from "@playwright/test"

const baseURL = process.env.STUDIO_URL ?? "http://127.0.0.1:5188"
export default defineConfig({
  testDir: "./tests",
  testMatch: "*.spec.ts",
  workers: 1,
  timeout: 30000,
  use: {
    baseURL,
    viewport: { width: 1440, height: 900 },
    screenshot: "only-on-failure",
    launchOptions: {
      args: [
        "--autoplay-policy=no-user-gesture-required",
        "--mute-audio",
        ...(process.platform === "darwin"
          ? ["--use-angle=metal", "--enable-gpu"]
          : ["--enable-unsafe-swiftshader"]),
      ],
    },
  },
  webServer: process.env.STUDIO_URL
    ? undefined
    : {
        command: "pnpm dev --port 5188 --strictPort --mode test --bypass-lock",
        url: baseURL,
        reuseExistingServer: false,
      },
})
