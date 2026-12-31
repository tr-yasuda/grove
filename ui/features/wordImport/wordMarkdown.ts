import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";

type Child = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;
// Keep imported documents within the Markdown editor's export and table limits.
const maxLength = 524288;
const maxCells = 10_000;
const maxDepth = 64;
const maxElements = 20_000;

function escapeText(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[\\`*_{}[\]#|~]/g, "\\$&")
    .replace(/^([ \t]*)(\d{1,9})([.)])/gm, "$1$2\\$3")
    .replace(/^([ \t]*)([-+=])/gm, "$1\\$2");
}
function attribute(node: Element, name: string) {
  return node.attrs.find((attr) => attr.name === name)?.value;
}
function children(node: Element, tag: string) {
  return node.childNodes.filter(
    (child): child is Element => "tagName" in child && child.tagName === tag,
  );
}

// Only consume Mammoth's generated fragment. Never mount it or follow its URLs.
export function wordMarkdown(html: string) {
  if (html.length > maxLength * 4) throw new RangeError();
  const fragment = parseFragment(html);
  let warnings = false;
  let elements = 0;
  let cells = 0;
  function check(nodes: Child[], depth: number) {
    if (depth > maxDepth) throw new RangeError();
    for (const node of nodes) {
      if (!("tagName" in node)) continue;
      if (++elements > maxElements) throw new RangeError();
      check(node.childNodes, depth + 1);
    }
  }
  check(fragment.childNodes, 0);
  function inTable(node: Element) {
    for (
      let parent = node.parentNode;
      parent && "tagName" in parent;
      parent = parent.parentNode
    ) {
      if (parent.tagName === "table") {
        return true;
      }
    }
    return false;
  }
  function renderTable(table: Element): string {
    if (inTable(table)) {
      warnings = true;
      return render(table.childNodes);
    }
    const rows = table.childNodes.flatMap((group) =>
      "tagName" in group ? children(group, "tr") : [],
    );
    if (!rows.length) {
      warnings = true;
      return "";
    }
    const occupiedUntil: number[] = [];
    const records = rows.map((row, index) => {
      const values: string[] = [];
      for (const cell of row.childNodes) {
        if (!("tagName" in cell) || !["th", "td"].includes(cell.tagName))
          continue;
        while (occupiedUntil[values.length] > index) values.push("");
        const across = Number(attribute(cell, "colspan") ?? 1);
        const down = Number(attribute(cell, "rowspan") ?? 1);
        if (
          !Number.isInteger(across) ||
          across < 1 ||
          !Number.isInteger(down) ||
          down < 1 ||
          index + down > rows.length
        )
          throw new Error();
        if ((values.length + across) * rows.length > maxCells)
          throw new RangeError();
        if (across > 1 || down > 1) warnings = true;
        const content = render(cell.childNodes).trim().replace(/\n+/g, " ");
        // GFM splits on unescaped pipes even inside a code span.
        const text = content.replace(/\|/g, (_, at: number) => {
          let start = at;
          while (start > 0 && content[start - 1] === "\\") start--;
          return (at - start) % 2 ? "|" : "\\|";
        });
        for (let column = 0; column < across; column++) {
          if (occupiedUntil[values.length] > index) throw new Error();
          occupiedUntil[values.length] = index + down;
          values.push(column === 0 ? text : "");
        }
      }
      return values;
    });
    const width = Math.max(...records.map((row) => row.length));
    const header = children(rows[0], "th").length > 0;
    if (!header) {
      records.unshift([]);
      warnings = true;
    }
    cells += width * records.length;
    if (cells > maxCells) throw new RangeError();
    if (!width) return "";
    records.splice(1, 0, Array<string>(width).fill("---"));
    return (
      records
        .map(
          (row) =>
            "| " +
            Array.from({ length: width }, (_, index) => row[index] ?? "").join(
              " | ",
            ) +
            " |",
        )
        .join("\n") + "\n\n"
    );
  }
  function list(node: Element): string {
    const ordered = node.tagName === "ol";
    if (ordered) warnings = true;
    return (
      children(node, "li")
        .map((item, i) => {
          const prefix = ordered ? String(i + 1) + ". " : "- ";
          const content = item.childNodes
            .map(
              (child) =>
                ("tagName" in child && ["ul", "ol"].includes(child.tagName)
                  ? "\n"
                  : "") + render([child]),
            )
            .join("")
            .trimEnd()
            .replace(/^(\[[ x]\])[^\S\r\n]*/, "$1 ");
          return (
            prefix + content.replace(/\n/g, "\n" + " ".repeat(prefix.length))
          );
        })
        .join("\n") + "\n\n"
    );
  }
  function render(nodes: Child[], literal = false): string {
    return nodes
      .map((node) => {
        if ("value" in node)
          return literal ? node.value : escapeText(node.value);
        if (!("tagName" in node)) return "";
        const tag = node.tagName;
        if (tag === "br") return literal ? "\n" : "  \n";
        if (tag === "table") return renderTable(node);
        if (tag === "ul" || tag === "ol") return list(node);
        if (tag === "input" && attribute(node, "type") === "checkbox")
          return attribute(node, "checked") !== undefined ? "[x]" : "[ ]";
        if (tag === "img") {
          warnings = true;
          return escapeText(attribute(node, "alt") ?? "");
        }
        const content = render(
          node.childNodes,
          literal || tag === "pre" || tag === "code",
        );
        if (literal) return content;
        if (tag === "td" || tag === "th" || tag === "tr") return content + " ";
        if (tag === "p" && /^\[[ x]\]/.test(content)) {
          const parent = node.parentNode;
          const prefix =
            parent && "tagName" in parent && parent.tagName === "li"
              ? ""
              : "- ";
          return (
            prefix + content.replace(/^(\[[ x]\])[^\S\r\n]*/, "$1 ") + "\n\n"
          );
        }
        if (tag === "p")
          return (
            content.replace(/^(?:\t| {4})/gm, (space) =>
              space === "\t" ? "&#9;" : "&#32;   ",
            ) + "\n\n"
          );
        if (/^h[1-6]$/.test(tag))
          return "#".repeat(Number(tag[1])) + " " + content + "\n\n";
        if (tag === "strong" || tag === "em" || tag === "s") {
          if (/^\[[ x]\]/.test(content)) {
            warnings = true;
            return content;
          }
          const marker = tag === "strong" ? "**" : tag === "em" ? "*" : "~~";
          return content.replace(
            /^(\s*)(\S[\s\S]*?)(\s*)$/,
            (_, start, text, end) => start + marker + text + marker + end,
          );
        }
        if (tag === "pre" || tag === "code") {
          // A backslash before a table delimiter is consumed even inside a code span.
          if (content.includes("\\|") && inTable(node)) {
            warnings = true;
            return escapeText(content);
          }
          let length = tag === "pre" ? 3 : 1;
          for (const run of content.matchAll(/`+/g))
            length = Math.max(length, run[0].length + 1);
          const fence = "`".repeat(length);
          return tag === "pre"
            ? fence + "\n" + content + "\n" + fence + "\n\n"
            : fence + " " + content + " " + fence;
        }
        if (tag === "blockquote")
          return content.trimEnd().replace(/^/gm, "> ") + "\n\n";
        warnings = true;
        return content;
      })
      .join("");
  }
  const markdown = render(fragment.childNodes).trimEnd() + "\n";
  if (markdown.length > maxLength) throw new RangeError();
  return { markdown, warnings };
}
