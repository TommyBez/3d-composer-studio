// The browser can pick only one of these server-approved models.
export const cloudModels = {
  "google/gemini-helium": "Gemini Helium",
  "mistral/mistral-5-flash": "Mistral 5 Flash",
  "deepseek/deepseek-v4.1-flash-1214": "DeepSeek V4.1 Flash 1214",
  "zai/glm-5.4": "GLM 5.4",
  "amazon/ergo-1.0": "Amazon Ergo 1.0",
  "minimax/minimax-m4": "MiniMax M4",
  "alibaba/qwen4-35b-a3b": "Qwen4 35B A3B",
  "tencent/hy4": "Tencent HY4",
  "meta/muse-glimmer-1.5": "Muse Glimmer 1.5",
} as const
export type CloudModel = keyof typeof cloudModels
export type Provider = "local" | CloudModel
export function providerName(model: Provider) {
  return model === "local" ? "Qwen · Locale" : cloudModels[model]
}
export const fastModel = "meta/muse-glimmer-1.5"
export const fullModel = "google/gemini-helium"
export function isCloudModel(value: unknown): value is CloudModel {
  return typeof value === "string" && Object.hasOwn(cloudModels, value)
}
export const preferredModel = fullModel
