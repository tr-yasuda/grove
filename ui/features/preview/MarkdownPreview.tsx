import DOMPurify from "dompurify";
import { marked, Renderer } from "marked";
import { createPortal } from "react-dom";
import { useLayoutEffect, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { MermaidFence } from "./MermaidFence.tsx";

type Fence = { source: string; placeholder: HTMLElement };

function renderMarkdown(text: string, content: HTMLDivElement): Fence[] {
  const sources = new Map<string, string>();
  const marker = crypto.randomUUID();
  const renderer = new Renderer();
  const renderCode = renderer.code.bind(renderer);
  renderer.code = (token) => {
    const code = renderCode(token);
    if (!/^mermaid(?:\s|$)/i.test(token.lang?.trim() ?? "")) return code;
    const id = `${marker}-${sources.size}`;
    sources.set(id, token.text);
    return `<div data-mermaid-fence="${id}">${code}</div>\n`;
  };
  const html = marked.parse(text, { async: false, renderer });
  content.replaceChildren(
    DOMPurify.sanitize(html, {
      RETURN_DOM_FRAGMENT: true,
      USE_PROFILES: { html: true },
      FORBID_TAGS: [
        "dialog",
        "details",
        "select",
        "textarea",
        "img",
        "form",
        "input",
        "style",
        "audio",
        "video",
        "button",
        "iframe",
        "object",
        "embed",
        "source",
        "link",
        "meta",
      ],
      FORBID_ATTR: [
        "autofocus",
        "contenteditable",
        "popover",
        "style",
        "href",
        "src",
        "id",
        "name",
        "class",
        "tabindex",
      ],
    }) ?? "",
  );
  // A document can contain raw HTML. Only slots created during this render get controls.
  return Array.from(
    content.querySelectorAll<HTMLElement>("[data-mermaid-fence]"),
  ).flatMap((placeholder) => {
    const source = sources.get(placeholder.dataset.mermaidFence ?? "");
    if (source === undefined) return [];
    placeholder.replaceChildren();
    return [{ source, placeholder }];
  });
}

export function MarkdownPreview({
  text,
  stale = false,
}: {
  text: string;
  stale?: boolean;
}) {
  const content = useRef<HTMLDivElement>(null);
  const [fences, setFences] = useState<Fence[]>([]);
  const [openFence, setOpenFence] = useState<number>();
  if (stale && openFence !== undefined) setOpenFence(undefined);
  useLayoutEffect(() => {
    const container = content.current!;
    try {
      setFences(renderMarkdown(text, container));
    } catch {
      container.textContent = tr(
        "Markdown を表示できませんでした。",
        "Could not render Markdown.",
      );
    }
  }, [text]);
  return (
    <>
      <div ref={content} />
      {fences.map(({ source, placeholder }, index) =>
        createPortal(
          <MermaidFence
            source={source}
            open={openFence === index}
            toggle={() => setOpenFence(openFence === index ? undefined : index)}
          />,
          placeholder,
        ),
      )}
    </>
  );
}
