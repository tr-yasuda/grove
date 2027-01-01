import { decodeHTMLStrict } from "entities";
import DOMPurify from "dompurify";
import { Renderer } from "marked";
import { createPortal } from "react-dom";
import { useLayoutEffect, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import {
  renderMarkdownBlocks,
  type MarkdownBlock,
} from "./markdownRenderedBlocks.ts";
import { BoundedTableTokenizer } from "./markdownTableTokenizer.ts";
import { markdownLinkTarget } from "./markdownLinkTarget.ts";
import {
  markdownHeadings,
  headingSlugger,
  headingText,
} from "./markdownHeadings.ts";
import { displayFormulas, formulaSlots } from "./markdownFormulas.ts";
import { MarkdownImageDialog } from "./MarkdownImageDialog.tsx";
import { markdownImageSlots } from "./markdownImageSlots.ts";
import { markdownCodeFences, displayCodeColors } from "./markdownCodeFences.ts";
import { MermaidFence } from "./MermaidFence.tsx";
import { DEFAULT_MARKDOWN_TEXT_SIZE } from "./MarkdownTextSize.tsx";

export type { MarkdownBlock } from "./markdownRenderedBlocks.ts";

type ImageSource = { path: string; session: string };
type PreviewImage = ReturnType<typeof renderMarkdown>["images"][number];
type Fence = { source: string; placeholder: HTMLElement };

type FileLinks = {
  path: string;
  cancel: () => void;
  open: (
    path: string,
    findLine: ((content: string) => number | undefined) | undefined,
  ) => void;
};

// Match the editor's table of contents limit when scanning a linked file.
const maxLinkedDocumentLength = 512 * 1024;
function linkedHeadingLine(content: string, slug: string) {
  if (content.length > maxLinkedDocumentLength)
    throw new RangeError("Linked document too large");
  // Monaco separates a leading BOM from the preview text. Keep the saved bytes for version checks.
  return markdownHeadings(
    content.replace(/^\uFEFF/, ""),
    new BoundedTableTokenizer(),
  ).headings.find((item) => item.slug === slug)?.line;
}

function attachLinks(
  content: HTMLDivElement,
  headingSlugs: Map<string, string>,
  linkTargets: Map<string, string>,
  fileLinks?: FileLinks,
) {
  const panel = content.closest<HTMLDivElement>(".document-preview");
  if (!panel) return;

  // Raw HTML can supply data attributes. Only this render's private markers identify Markdown tokens.
  const headings = new Map<string, HTMLElement>();
  for (const heading of content.querySelectorAll<HTMLElement>(
    ":is(h1,h2,h3,h4,h5,h6)[data-markdown-heading]",
  )) {
    const slug = headingSlugs.get(heading.dataset.markdownHeading ?? "");
    heading.removeAttribute("data-markdown-heading");
    if (slug && !heading.closest("[hidden], [inert]"))
      headings.set(slug, heading);
  }

  for (const link of content.querySelectorAll<HTMLAnchorElement>(
    "a[data-markdown-link]",
  )) {
    const href = linkTargets.get(link.dataset.markdownLink ?? "");
    link.removeAttribute("data-markdown-link");
    if (!href || !link.textContent?.trim()) continue;
    const target = fileLinks && markdownLinkTarget(fileLinks.path, href);
    const otherFile = target && target.path !== fileLinks?.path;
    const sameFileTop = target && !otherFile && !target.fragment;
    const slug = target?.fragment ?? localFragment(href);
    const heading = slug ? headings.get(slug) : undefined;
    if (!otherFile && !heading && !sameFileTop) continue;
    if (otherFile) {
      const destination = target.path + (slug ? "#" + slug : "");
      const description =
        tr("原稿を開く", "Open in editor") + " · " + destination;
      if (!link.title) link.title = description;
      link.setAttribute("aria-description", description);
    }

    link.setAttribute("role", "link");
    link.tabIndex = 0;
    link.className =
      "cursor-pointer text-[#a7d5b7] underline underline-offset-2 hover:text-white focus-visible:outline focus-visible:outline-grove-green";
    const reveal = () => {
      if (!content.contains(link) || link.closest("[inert]")) return;
      fileLinks?.cancel();
      if (otherFile) {
        fileLinks?.open(
          target.path,
          slug ? (content) => linkedHeadingLine(content, slug) : undefined,
        );
        return;
      }
      if (!heading) {
        panel.focus({ preventScroll: true });
        panel.scrollTop = 0;
        return;
      }
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      panel.scrollTop +=
        heading.getBoundingClientRect().top -
        panel.getBoundingClientRect().top -
        panel.clientTop;
    };
    link.addEventListener("click", reveal);
    link.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      reveal();
    });
  }
}

function renderMarkdown(
  text: string,
  content: HTMLDivElement,
  fileLinks?: FileLinks,
  imageSource?: ImageSource,
) {
  const sources = new Map<string, string>();
  const marker = crypto.randomUUID();
  const renderer = new Renderer();
  const imageSlots =
    imageSource && markdownImageSlots(imageSource.path, marker, renderer);
  renderer.checkbox = ({ checked }) => {
    const state = checked
      ? tr("完了", "Completed")
      : tr("未完了", "Incomplete");
    return `<span role="img" aria-label="${state}">${checked ? "☑" : "☐"}</span> `;
  };
  const headingSlugs = new Map<string, string>();
  const linkTargets = new Map<string, string>();
  const nextHeadingSlug = headingSlugger();
  const renderHeading = renderer.heading.bind(renderer);
  renderer.heading = (token) => {
    const id = `${marker}-${headingSlugs.size}`;
    headingSlugs.set(id, nextHeadingSlug(headingText(token)));
    return renderHeading(token).replace(
      /^<h[1-6](?=>)/,
      `$& data-markdown-heading="${id}"`,
    );
  };
  const renderLink = renderer.link.bind(renderer);
  renderer.link = (token) => {
    const html = renderLink(token);
    const id = `${marker}-${linkTargets.size}`;
    linkTargets.set(id, token.href);
    return html.replace(/^<a /, `<a data-markdown-link="${id}" `);
  };

  const codeFences = markdownCodeFences(marker);
  const renderCode = renderer.code.bind(renderer);
  renderer.code = (token) => {
    const code = renderCode(token);
    if (!/^mermaid(?:\s|$)/i.test(token.lang?.trim() ?? ""))
      return codeFences.tag(code, token.lang ?? "");
    const id = `${marker}-${sources.size}`;
    sources.set(id, token.text);
    return `<div data-mermaid-fence="${id}">${code}</div>\n`;
  };
  const formulas = formulaSlots(marker);
  const positions = renderMarkdownBlocks(
    text,
    renderer,
    marker,
    formulas.placeholder,
  );
  content.replaceChildren(
    DOMPurify.sanitize(positions.html, {
      RETURN_DOM_FRAGMENT: true,
      USE_PROFILES: { html: true },
      FORBID_TAGS: [
        "dialog",
        "label",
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
  const fences = Array.from(
    content.querySelectorAll<HTMLElement>("[data-mermaid-fence]"),
  ).flatMap((placeholder) => {
    const source = sources.get(placeholder.dataset.mermaidFence ?? "");
    if (source === undefined) return [];
    placeholder.replaceChildren();
    return [{ source, placeholder }];
  });
  const images = imageSlots?.collect(content) ?? [];
  attachLinks(content, headingSlugs, linkTargets, fileLinks);
  const blocks = positions.collect(content);
  return {
    fences,
    codeFences: codeFences.collect(content),
    images,
    blocks,
    formulas: formulas.collect(content),
  };
}

export function MarkdownPreview({
  text,
  textSize = DEFAULT_MARKDOWN_TEXT_SIZE,
  stale = false,
  fileLinks,
  imageSource,
  onBlocks,
}: {
  text: string;
  textSize?: number;
  stale?: boolean;
  fileLinks?: FileLinks;
  imageSource?: ImageSource;
  onBlocks?: (blocks: MarkdownBlock[]) => void;
}) {
  const content = useRef<HTMLDivElement>(null);
  const formulas = useRef<ReturnType<typeof renderMarkdown>["formulas"]>([]);
  const [fences, setFences] = useState<Fence[]>([]);
  const [images, setImages] = useState<PreviewImage[]>([]);
  const [selected, setSelected] = useState<
    PreviewImage & { source: ImageSource }
  >();
  if (stale && selected) setSelected(undefined);
  const [openFence, setOpenFence] = useState<number>();
  if (stale && openFence !== undefined) setOpenFence(undefined);
  useLayoutEffect(() => {
    const container = content.current!;
    let rendered: ReturnType<typeof renderMarkdown>;
    try {
      rendered = renderMarkdown(text, container, fileLinks, imageSource);
    } catch {
      container.textContent = tr(
        "Markdown を表示できませんでした。",
        "Could not render Markdown.",
      );
      rendered = {
        codeFences: [],
        images: [],
        fences: [],
        blocks: [],
        formulas: [],
      };
    }
    formulas.current = rendered.formulas;
    setImages(rendered.images);
    setSelected(undefined);
    setFences(rendered.fences);
    onBlocks?.(rendered.blocks);
    return displayCodeColors(rendered.codeFences);
  }, [text, onBlocks, fileLinks, imageSource]);
  useLayoutEffect(() => {
    if (!stale) return displayFormulas(formulas.current);
  }, [text, onBlocks, stale, fileLinks, imageSource]);
  useLayoutEffect(() => {
    if (openFence === undefined || !onBlocks) return;
    const target = fences[openFence]?.placeholder;
    const panel = target?.closest<HTMLElement>(".document-preview");
    if (!target || !panel) return;
    // Closing the previous diagram can move the newly selected one outside the viewport.
    const offset =
      target.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    if (offset < 0 || offset > panel.clientHeight / 2)
      panel.scrollTop += offset;
  }, [openFence, fences, onBlocks]);
  return (
    <>
      <div
        ref={content}
        className="markdown-preview-content"
        style={{ fontSize: textSize }}
      />
      {images.map((image) =>
        createPortal(
          <button
            type="button"
            className="inline-flex max-w-full flex-wrap items-center gap-1 border! border-grove-line! bg-white/5! px-2! py-1! text-left! whitespace-normal wrap-anywhere hover:bg-grove-sel!"
            aria-haspopup="dialog"
            disabled={stale}
            onClick={() => {
              if (
                !imageSource ||
                !content.current?.contains(image.placeholder) ||
                image.placeholder.closest("[inert]")
              )
                return;
              fileLinks?.cancel();
              setSelected({ ...image, source: imageSource });
            }}
          >
            <span className="text-[#a7d5b7]">
              {image.linked
                ? tr("リンク先の画像を表示", "Show linked image")
                : tr("画像を表示", "Show image")}
            </span>
            {image.alt && <span>{image.alt}</span>}
            <span className="text-xs text-[#bac8c1]">{image.path}</span>
          </button>,
          image.placeholder,
        ),
      )}
      {selected && selected.source === imageSource && (
        <MarkdownImageDialog
          session={selected.source.session}
          path={selected.path}
          alt={selected.alt}
          title={selected.title}
          close={() => setSelected(undefined)}
        />
      )}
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
function localFragment(raw: string) {
  const href = decodeHTMLStrict(raw);
  if (!href.startsWith("#") || href.length === 1) return;
  try {
    return decodeURIComponent(href.slice(1));
  } catch {
    return;
  }
}
