export const mutationTargets: Record<
  string,
  { killed: number; reviewed: string[] }
> = {
  "src/modules/claude/auth.ts": { killed: 35, reviewed: [] },
  "src/modules/codex/usage.ts": { killed: 72, reviewed: [] },
  "src/modules/lsp/frames.ts": {
    killed: 105,
    reviewed: [
      "Timeout 23:12 offset <= chunk.length",
      "Timeout 23:35 {}",
      "Timeout 71:11 false",
      "Timeout 71:47 {}",
    ],
  },
  "src/modules/git/pathFields.ts": {
    killed: 24,
    reviewed: [
      "Survived 8:7 false",
      "Timeout 12:23 start <= data.length",
      "Timeout 12:45 {}",
      "Timeout 18:13 end - 1",
    ],
  },
  "src/modules/github/delivery.ts": { killed: 63, reviewed: [] },
  "src/modules/terminal/outputFlow.ts": {
    killed: 25,
    reviewed: ["Survived 38:9 true"],
  },
  "src/platform/jsonLines.ts": {
    killed: 90,
    reviewed: [
      "Survived 38:14 offset <= chunk.length",
      "Timeout 38:37 {}",
      "Timeout 40:13 false",
      "Timeout 40:25 +1",
      "Timeout 40:29 {}",
      "Survived 45:13 true",
      "Timeout 50:18 newline - 1",
      "Survived 74:9 true",
      "Survived 74:9 required >= this.pending.length",
      "Survived 76:24 Math.max(this.maxBytes + 1, Math.max(required, INITIAL_CAPACITY, this.pending.length * 2))",
      "Survived 78:46 this.pending.length / 2",
    ],
  },
  "ui/shared/crc32.ts": {
    killed: 18,
    reviewed: ["Timeout 2:30 bit--", "Timeout 9:42 offset--"],
  },
  "ui/features/notebook/notebookPng.ts": {
    killed: 173,
    reviewed: [
      "Timeout 75:5 {}",
      "Survived 45:5 bytes.length <= signatureBytes + IHDR_PAYLOAD_BYTES + CHUNK_OVERHEAD_BYTES",
      'Survived 70:51 ""',
      "Survived 100:7 dataBytes -= length",
    ],
  },
  "ui/features/search/fileIndex.ts": { killed: 35, reviewed: [] },
  "ui/features/search/fileSlots.ts": { killed: 14, reviewed: [] },
  "ui/features/search/search.ts": {
    killed: 101,
    reviewed: [
      "Survived 46:11 false",
      "Survived 48:9 false",
      "Survived 49:9 lastOffset >= 1",
      "Survived 50:10 candidate.indexOf(lastCharacter, lastOffset) < 0 && candidate.indexOf(penultimate, lastOffset - 1) < 0",
      "Survived 50:10 false",
      "Survived 50:10 candidate.indexOf(lastCharacter, lastOffset) <= 0",
      "Survived 51:11 false",
      "Survived 51:11 candidate.indexOf(penultimate, lastOffset - 1) <= 0",
      "Survived 73:9 cursor <= 0",
      "Survived 74:10 false",
      "Survived 74:42 hits[RESULT_LIMIT - 1].score > score",
    ],
  },
  "ui/features/search/searchIndex.ts": {
    killed: 37,
    reviewed: [
      "Survived 39:9 true",
      "Survived 45:15 newEntries.keys.concat(historyEntries.keys)",
    ],
  },
};
