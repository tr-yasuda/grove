import { relativeMarkdownReference } from "../preview/markdownLinkTarget.ts";
import { decodeHTMLStrict } from "entities";
import type { Tokens } from "marked";

const uriScheme = /^[a-z][a-z\d+.-]*:/i;
const invalidLinkTextCharacter = /[\p{Cc}\p{Cs}]/u;

function isSupportedLinkDestination(destination: string): boolean {
  if (
    !destination.trim() ||
    invalidLinkTextCharacter.test(destination) ||
    destination.includes("\\")
  )
    return false;

  if (uriScheme.test(destination))
    return (
      /^(?:https?:\/\/[^/?#\s]|mailto:.+)/i.test(destination) &&
      URL.canParse(encodeLinkSpaces(destination))
    );

  const local = relativeMarkdownReference(destination);
  return !!local && (local.parts.length > 0 || !!local.fragment);
}

function encodeLinkSpaces(destination: string): string {
  return destination.replace(/\s/g, encodeURIComponent);
}

export function markdownLinkMarkup(
  label: string,
  destination: string,
  title: string,
): string {
  if (!label.trim()) throw Error("label");
  if (!isSupportedLinkDestination(destination)) throw Error("destination");
  if (invalidLinkTextCharacter.test(title)) throw Error("title");

  // Marked percent-encodes literal brackets in href, including IPv6 hosts,
  // and a pipe would split a GFM table cell before Marked reads its link.
  const href = encodeLinkSpaces(destination)
    .replace(/[\\()<>]/g, "\\$&")
    .replaceAll("&", "&amp;")
    .replace(/[[\]|]/g, (character) => `&#${character.charCodeAt(0)};`);
  const escapedTitle = title
    .replace(/[\\"]/g, "\\$&")
    .replaceAll("&", "&amp;")
    .replaceAll("|", "&#124;");
  return `[${label}](${href}${escapedTitle ? ` "${escapedTitle}"` : ""})`;
}

export function matchesMarkdownLinkTarget(
  actual: Pick<Tokens.Link, "href" | "title">,
  destination: string,
  title: string,
): boolean {
  return (
    decodeHTMLStrict(actual.href) === encodeLinkSpaces(destination) &&
    decodeHTMLStrict(actual.title ?? "") === title
  );
}
