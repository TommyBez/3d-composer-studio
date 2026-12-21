import { resolve } from "node:path"

export const models = {
  speech: {
    file: "ggml-large-v3-turbo-q5_0.bin",
    repo: "ggerganov/whisper.cpp",
    rev: "5359861c739e955e79d9a303bcbc70fb988958b1",
    sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
    size: 574041195,
  },
  composer:
    process.env.STUDIO_LOCAL_MODEL === "9b"
      ? {
          file: "Qwen3.5-9B-Q4_K_M.gguf",
          repo: "unsloth/Qwen3.5-9B-GGUF",
          rev: "3885219b6810b007914f3a7950a8d1b469d598a5",
          sha256: "03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8",
          size: 5680522464,
        }
      : {
          file: "Qwen3.5-4B-Q4_K_M.gguf",
          repo: "unsloth/Qwen3.5-4B-GGUF",
          rev: "e87f176479d0855a907a41277aca2f8ee7a09523",
          sha256: "00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4",
          size: 2740937888,
        },
}

export function modelPath(name: keyof typeof models) {
  return resolve(".models", models[name].file)
}
