// What the studio can open, by what the file is.
export type Kind = "project" | "midi" | "audio"

export const projects = ".composer,.helium,.json"
export const openable = projects + ",.mid,.midi"

export function kindOf({ name, type }: { name: string; type: string }): Kind {
  if (/\.midi?$/i.test(name) || /^audio\/(x-|sp-)?midi?$/.test(type)) return "midi"
  if (/\.(wave?|mp3|m4a|aac|ogg|oga|opus|flac|aiff?|weba)$/i.test(name) || type.startsWith("audio/"))
    return "audio"
  return "project"
}
