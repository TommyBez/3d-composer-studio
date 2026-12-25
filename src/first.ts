import { loadProject } from "./music/library.ts"

// The song that was open when the page was closed. It is asked for before the
// rest of the page is read, which takes as long as the answer.
export const previous = loadProject()
// Whoever waits for it hears of a failure.
previous.catch(() => {})
