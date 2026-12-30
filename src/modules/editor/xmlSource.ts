export class XmlDoctype extends Error {
  readonly root: string | undefined;

  constructor(declaration: string) {
    super("DTD を含む XML は解析できません。");
    this.root = /^<!DOCTYPE[ \t\r\n]+([^ \t\r\n>[]+)/.exec(declaration)?.[1];
  }
}

export type XmlMarkup = { start: number; end: number } & (
  | { kind: "open" | "close"; name: string }
  | { kind: "other" | "cdata" }
);

export function* xmlSourceMarkup(source: string): Generator<XmlMarkup> {
  const markup = /<!--|<!\[CDATA\[|<\?|<!DOCTYPE|<\/?[^<>!?"'=/ \t\r\n]+/g;
  const tagBoundary = /"[^"]*"|'[^']*'|>/g;
  for (let match = markup.exec(source); match; match = markup.exec(source)) {
    const token = match[0];
    if (token === "<!DOCTYPE") throw new XmlDoctype(source.slice(match.index));
    if (token === "<!--" || token === "<![CDATA[" || token === "<?") {
      const ending = token === "<!--" ? "-->" : token === "<?" ? "?>" : "]]>";
      const end = source.indexOf(ending, markup.lastIndex);
      if (end < 0) throw Error("XML マークアップの終端がありません。");
      markup.lastIndex = end + ending.length;
      yield {
        kind: token === "<![CDATA[" ? "cdata" : "other",
        start: match.index,
        end: markup.lastIndex,
      };
      continue;
    }
    tagBoundary.lastIndex = markup.lastIndex;
    let boundary = tagBoundary.exec(source);
    while (boundary && boundary[0] !== ">") boundary = tagBoundary.exec(source);
    if (!boundary) throw Error("XML タグの終端がありません。");
    markup.lastIndex = tagBoundary.lastIndex;
    yield {
      kind: token.startsWith("</") ? "close" : "open",
      name: token.replace(/^<\/?/, ""),
      start: match.index,
      end: markup.lastIndex,
    };
  }
}

export function* xmlStartTags(source: string) {
  for (const token of xmlSourceMarkup(source)) {
    if (token.kind === "open") yield token;
  }
}

export function xmlDeclaredEncoding(source: string) {
  return /^\ufeff?<\?xml[ \t\r\n]+[^?]*?[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(["'])([\w.-]+)\1/.exec(
    source,
  )?.[2];
}
