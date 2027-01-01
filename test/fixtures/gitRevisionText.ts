export function gitRevisionText(before: string | null, after: string | null) {
  function side(text: string | null, id: string) {
    return text === null
      ? { kind: "absent" as const }
      : { kind: "file" as const, id, bytes: new TextEncoder().encode(text) };
  }
  return {
    before: side(before, "1".repeat(40)),
    after: side(after, before === after ? "1".repeat(40) : "2".repeat(40)),
  };
}
