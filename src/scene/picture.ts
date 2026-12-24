// The shapes a video can have, in pixels.
export const pictures = {
  landscape: { name: "Landscape", detail: "16:9", size: [1920, 1080] },
  vertical: { name: "Vertical", detail: "9:16", size: [1080, 1920] },
  square: { name: "Square", detail: "1:1", size: [1080, 1080] },
} as const
export type Picture = keyof typeof pictures
