let pending = Buffer.alloc(0);
let text = "";
let failedSymbolRequest = false;

function answer(id: number, result: unknown) {
  const body = JSON.stringify({ jsonrpc: "2.0", id, result });
  process.stdout.write(
    `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

function symbol(
  name: string,
  kind: number,
  line: number,
  column: number,
  endLine = line,
  endColumn = column + name.length,
) {
  return {
    name,
    kind,
    range: {
      start: { line, character: 0 },
      end: { line: endLine, character: endColumn },
    },
    selectionRange: {
      start: { line, character: column },
      end: { line, character: column + name.length },
    },
  };
}

for await (const bytes of process.stdin as AsyncIterable<Buffer>) {
  pending = Buffer.concat([pending, bytes]);
  while (true) {
    const boundary = pending.indexOf("\r\n\r\n");
    if (boundary < 0) break;
    const length = Number(
      pending.subarray(0, boundary).toString().split(": ")[1],
    );
    if (pending.length < boundary + 4 + length) break;
    const message = JSON.parse(
      pending.subarray(boundary + 4, boundary + 4 + length).toString(),
    );
    pending = pending.subarray(boundary + 4 + length);
    switch (message.method) {
      case "initialize":
        answer(message.id, {
          capabilities: {
            textDocumentSync: { openClose: true, change: 1 },
            documentSymbolProvider: !process.argv.includes("unsupported"),
            hoverProvider: true,
          },
        });
        break;
      case "textDocument/didOpen":
        text = message.params.textDocument.text;
        break;
      case "textDocument/didChange":
        text = message.params.contentChanges[0].text;
        break;
      case "textDocument/documentSymbol": {
        const changedName = text.includes("checked_Updated");
        if (changedName && !failedSymbolRequest) {
          failedSymbolRequest = true;
          answer(message.id, [{ name: "Invalid symbol" }]);
          break;
        }
        const field = changedName
          ? "checked_Updated"
          : text.includes("Updated")
            ? "Updated"
            : "Balance";
        answer(message.id, [
          symbol("run", 12, 6, 5),
          {
            ...symbol("Wallet", 23, 2, 5, 5, 1),
            children: [symbol("Total", 8, 4, 1), symbol(field, 8, 3, 1)],
          },
        ]);
        break;
      }
      case "shutdown":
        answer(message.id, null);
        break;
      case "exit":
        process.exit(0);
    }
  }
}
