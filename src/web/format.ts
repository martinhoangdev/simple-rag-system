const KB = 1024;
const MB = 1024 * KB;

// 2_621_440 -> "2.5 MB"
export function formatBytes(bytes: number): string {
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`;
  if (bytes >= KB) return `${(bytes / KB).toFixed(1)} KB`;
  return `${bytes} B`;
}

// UTC, so the same Document reads the same on every machine: "2026-03-04 10:20 UTC".
export function formatTimestamp(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}
