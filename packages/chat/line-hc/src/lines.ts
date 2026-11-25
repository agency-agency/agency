// A newline splitter for hc's plain mode: one JSON-RPC message per line, split anywhere across chunks, UTF-8 kept whole.

/**
 * Returns a feed for socket chunks that calls `onLine` with each complete line (without its newline; blank lines
 * skipped). A line longer than `limit` bytes calls `onOversize` once and stops the feed: the caller drops the
 * connection, since nothing after it can be trusted.
 */
export function lineSplitter(limit: number, onLine: (line: string) => void, onOversize: (bytes: number) => void): (chunk: Buffer) => void {
  let parts: Buffer[] = []
  let size = 0
  let stopped = false
  return (chunk: Buffer) => {
    if (stopped) return
    let start = 0
    while (start < chunk.length) {
      const nl = chunk.indexOf(0x0a, start)
      const end = nl < 0 ? chunk.length : nl
      size += end - start
      if (size > limit) {
        stopped = true
        parts = []
        onOversize(size)
        return
      }
      if (end > start) parts.push(chunk.subarray(start, end))
      if (nl < 0) return
      const line = (parts.length === 1 ? parts[0]! : Buffer.concat(parts)).toString('utf8')
      parts = []
      size = 0
      start = nl + 1
      if (line.trim() !== '') onLine(line)
      if (stopped) return
    }
  }
}
