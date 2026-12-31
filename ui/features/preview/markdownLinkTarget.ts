import { decodeHTMLStrict } from "entities";

const uriScheme = /^[a-z][a-z\d+.-]*:/i;
const controlCharacter = /\p{Cc}/u;

function isAbsoluteReferencePart(part: string): boolean {
  return part.startsWith("/") || uriScheme.test(part.trimStart());
}

export function isAbsoluteMarkdownLinkReference(href: string): boolean {
  const destination = decodeHTMLStrict(href);
  if (destination.startsWith("/")) return true;
  const [firstPart] = destination.split(/[/?#]/, 1);
  if (isAbsoluteReferencePart(firstPart)) return true;
  try {
    return isAbsoluteReferencePart(decodeURIComponent(firstPart));
  } catch {
    return false;
  }
}

export function relativeMarkdownReference(destination: string) {
  const fragmentStart = destination.indexOf("#");
  const reference =
    fragmentStart === -1 ? destination : destination.slice(0, fragmentStart);
  if (reference.includes("?")) return;
  try {
    const fragment =
      fragmentStart === -1
        ? ""
        : decodeURIComponent(destination.slice(fragmentStart + 1));
    if (controlCharacter.test(fragment)) return;
    const parts = reference ? reference.split("/").map(decodeURIComponent) : [];
    const last = parts.at(-1);
    if (
      isAbsoluteReferencePart(parts[0] ?? "") ||
      last === "." ||
      last === ".."
    )
      return;
    if (
      parts.some(
        (part) =>
          !part ||
          /[/\\]/.test(part) ||
          controlCharacter.test(part) ||
          /^\.git$/i.test(part),
      )
    )
      return;
    return { parts, fragment };
  } catch {
    return;
  }
}

export function markdownLinkTarget(
  currentPath: string,
  href: string,
): { path: string; fragment?: string } | undefined {
  const reference = relativeMarkdownReference(decodeHTMLStrict(href));
  if (!reference || !reference.parts.length) return;
  const parts = currentPath.split("/");
  parts.pop();
  for (const part of reference.parts) {
    if (part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  const path = parts.join("/");
  return reference.fragment ? { path, fragment: reference.fragment } : { path };
}
