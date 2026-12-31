import { marked, Renderer } from "marked";
import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { markdownBlocks } from "../preview/markdownBlocks.ts";
import {
  headingText,
  headingSlugger,
  markdownHeadings,
} from "../preview/markdownHeadings.ts";
import { markdownLinkTarget } from "../preview/markdownLinkTarget.ts";
import { BoundedTableTokenizer } from "../preview/markdownTableTokenizer.ts";
import { markdownLinkContext } from "./markdownLinkContext.ts";
import {
  MAX_MARKDOWN_SUGGESTIONS,
  markdownPathSuggestions,
} from "./markdownPathSuggestions.ts";

export type LinkRequest = {
  source: string;
  offset: number;
  path: string;
  files: readonly string[];
};

export type LinkSuggestions = {
  kind: "heading" | "path";
  start: number;
  end: number;
  prefix: string;
  items: { label: string; insertText: string }[];
};

export async function markdownLinkSuggestions(
  request: LinkRequest,
  read: (path: string) => Promise<string>,
): Promise<LinkSuggestions | undefined> {
  const { source, offset, path, files } = request;
  const context = markdownLinkContext(source, offset);
  if (!context) return;
  const { kind, start, end, href, prefix, image } = context;
  if (kind === "path")
    return {
      kind,
      start,
      end,
      prefix,
      items: markdownPathSuggestions(path, files, prefix),
    };
  if (image) return;
  const target = href ? markdownLinkTarget(path, href)?.path : path;
  if (!target || !/\.(?:md|markdown)$/i.test(target)) return;
  const local = target === path;
  if (!local && !files.includes(target)) return;
  const text = local ? source : (await read(target)).replace(/^\uFEFF/, "");
  const tokenizer = new BoundedTableTokenizer();
  const headings = local
    ? previewHeadings(text, tokenizer)
    : markdownHeadings(text, tokenizer).headings;
  const match = decodeURIComponent(prefix).toLowerCase();
  const items = [];
  for (const { slug, label } of headings) {
    if (
      !slug ||
      (!slug.includes(match) && !label.toLowerCase().includes(match))
    )
      continue;
    items.push({ label, insertText: slug });
    if (items.length === MAX_MARKDOWN_SUGGESTIONS) break;
  }
  return { kind, start, end, prefix, items };
}

// In the current preview, a heading in a quote or list has a DOM target even without a source line.
function previewHeadings(source: string, tokenizer: BoundedTableTokenizer) {
  const { tokens } = markdownBlocks(
    source.replace(/\r\n?/g, "\n"),
    true,
    tokenizer,
  );
  const slug = headingSlugger();
  const headings: { label: string; slug: string }[] = [];
  const marker = crypto.randomUUID();
  const renderer = new Renderer();
  renderer.heading = (token) => {
    const label = headingText(token);
    const index = headings.length;
    headings.push({ label, slug: slug(label) });
    return `<h${token.depth} data-${marker}="${index}"></h${token.depth}>\n`;
  };
  const html = marked.parser(tokens, { ...marked.defaults, renderer });
  if (!/\b(?:hidden|inert)\b/i.test(html)) return headings;
  // Parse without a browser DOM so raw HTML cannot trigger resource requests.
  // Hidden headings still consume a slug before the preview filters its targets.
  const visible = new Set<number>();
  const remaining: DefaultTreeAdapterTypes.ChildNode[] = [
    ...parseFragment(html).childNodes,
  ];
  while (remaining.length) {
    const node = remaining.pop();
    if (!node || !("attrs" in node)) continue;
    if (node.attrs.some(({ name }) => name === "hidden" || name === "inert"))
      continue;
    const id = node.attrs.find(({ name }) => name === `data-${marker}`);
    if (id) visible.add(Number(id.value));
    for (const child of node.childNodes) remaining.push(child);
  }
  return headings.filter((_, index) => visible.has(index));
}
