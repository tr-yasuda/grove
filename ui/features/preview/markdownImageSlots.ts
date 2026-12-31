import { decodeHTMLStrict } from "entities";
import type { Renderer, Tokens } from "marked";
import { markdownInlineText } from "./markdownInlineText.ts";
import { markdownLinkTarget } from "./markdownLinkTarget.ts";

type ImageReference = {
  path: string;
  alt: string;
  title: string;
  linked?: boolean;
};

export function markdownImageSlots(
  path: string,
  marker: string,
  renderer: Renderer,
) {
  const references = new Map<string, ImageReference>();
  function imageSlot(token: Tokens.Image | Tokens.Link) {
    if (/[?#]/.test(decodeHTMLStrict(token.href))) return;
    const target = markdownLinkTarget(path, token.href);
    if (!target || !/\.(?:png|jpe?g|gif|webp|ico)$/i.test(target.path)) return;
    const id = `${marker}-${references.size}`;
    references.set(id, {
      path: target.path,
      alt: markdownInlineText(token.tokens),
      title: decodeHTMLStrict(token.title ?? ""),
      ...(token.type === "link" ? { linked: true } : {}),
    });
    return `<span data-markdown-image="${id}"></span>`;
  }
  const renderImage = renderer.image.bind(renderer);
  renderer.image = (token) => imageSlot(token) ?? renderImage(token);
  const renderLink = renderer.link.bind(renderer);
  renderer.link = (token) => {
    if (token.tokens.length === 1 && token.tokens[0].type === "image") {
      const full = imageSlot(token);
      if (full) {
        const thumbnail = renderer.parser.parseInline(token.tokens);
        return thumbnail + " " + full;
      }
    }
    return renderLink(token);
  };

  return {
    collect(content: HTMLElement) {
      const lastImageByLink = new Map<HTMLAnchorElement, HTMLElement>();
      return Array.from(
        content.querySelectorAll<HTMLElement>("span[data-markdown-image]"),
      ).flatMap((placeholder) => {
        const id = placeholder.dataset.markdownImage ?? "";
        placeholder.removeAttribute("data-markdown-image");
        const reference = references.get(id);
        if (!reference) return [];
        references.delete(id);
        if (placeholder.closest('[hidden], [inert], [aria-hidden="true" i]'))
          return [];
        const link = placeholder.closest("a");
        if (link && content.contains(link)) {
          placeholder.before(reference.alt);
          (lastImageByLink.get(link) ?? link).after(placeholder);
          lastImageByLink.set(link, placeholder);
        }
        return [{ placeholder, ...reference }];
      });
    },
  };
}
