type AttributeRange = {
  from: number;
  to: number;
  valueFrom: number;
  valueTo: number;
  quote: "'" | '"';
};

type StartTag = {
  name: string;
  from: number;
  to: number;
  insertAt: number;
  attributes: Map<string, AttributeRange>;
};

export function xmlAttributeRanges(source: string, cursor: number) {
  const tags: StartTag[] = [];
  const open: StartTag[] = [];
  let target: StartTag | undefined;
  let protectedCursor = false;
  const name = /<([^\t\r\n />=]+)/y;
  const attribute =
    /[\t\r\n ]+([^\t\r\n />=]+)[\t\r\n ]*=[\t\r\n ]*(?:"([^"]*)"|'([^']*)')/y;
  const delimiter = /[\t\r\n ]*(\/?)>/y;

  for (let offset = 0; offset < source.length;) {
    const from = source.indexOf("<", offset);
    if (from === -1) break;
    const terminator = source.startsWith("<!--", from)
      ? "-->"
      : source.startsWith("<![CDATA[", from)
        ? "]]>"
        : source.startsWith("<?", from)
          ? "?>"
          : undefined;
    if (terminator) {
      const to = source.indexOf(terminator, from + 2);
      if (to === -1) return "syntax";
      offset = to + terminator.length;
      if (from <= cursor && cursor < offset) protectedCursor = true;
      continue;
    }
    if (source.startsWith("<!DOCTYPE", from)) return "doctype";
    if (source.startsWith("</", from)) {
      const to = source.indexOf(">", from + 2);
      const tag = open.pop();
      if (to === -1 || !tag) return "syntax";
      tag.to = offset = to + 1;
      continue;
    }

    name.lastIndex = from;
    const match = name.exec(source);
    if (!match) return "syntax";
    let insertAt = name.lastIndex;
    const attributes = new Map<string, AttributeRange>();
    for (;;) {
      attribute.lastIndex = insertAt;
      const match = attribute.exec(source);
      if (!match) break;
      const to = attribute.lastIndex;
      const value = match[2] ?? match[3];
      attributes.set(match[1], {
        from: insertAt,
        to,
        valueFrom: to - 1 - value.length,
        valueTo: to - 1,
        quote: match[2] === undefined ? "'" : '"',
      });
      insertAt = to;
    }
    delimiter.lastIndex = insertAt;
    const close = delimiter.exec(source);
    if (!close) return "syntax";
    offset = delimiter.lastIndex;
    const tag = { name: match[1], from, to: offset, insertAt, attributes };
    tags.push(tag);
    if (!close[1]) open.push(tag);
  }
  if (open.length) return "syntax";
  if (!protectedCursor) {
    for (const tag of tags) {
      if (tag.from <= cursor && cursor < tag.to) target = tag;
    }
  }
  return { tags, target };
}
