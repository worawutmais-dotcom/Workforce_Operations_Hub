export const backendRevisionFromSource = (source) =>
  source.match(/sourceRevision\s*:\s*["']([^"']+)["']/)?.[1] ?? '';
