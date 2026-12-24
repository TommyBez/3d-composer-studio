import { Cleaner, type Block } from "./cleaning.ts"

let device: string | undefined
let cleaner: Cleaner

self.onmessage = ({ data }: MessageEvent<Block | { rate: number; device: string }>) => {
  if ("at" in data) {
    self.postMessage(cleaner.clean(data))
    return
  }
  cleaner = new Cleaner(data.rate, data.device === device ? cleaner : undefined)
  device = data.device
}
