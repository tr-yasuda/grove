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

export function markdownLinkTarget(
  currentPath: string,
  href: string,
): { path: string; fragment?: string } | undefined {
  const destination = decodeHTMLStrict(href);
  const fragmentStart = destination.indexOf("#");
  const reference =
    fragmentStart === -1 ? destination : destination.slice(0, fragmentStart);
  if (reference.includes("?")) return;

  const parts = currentPath.split("/");
  parts.pop();

  try {
    const relativeParts = reference.split("/").map(decodeURIComponent);
    const lastPart = relativeParts.at(-1);
    if (
      isAbsoluteReferencePart(relativeParts[0]) ||
      lastPart === "." ||
      lastPart === ".."
    )
      return;

    for (const part of relativeParts) {
      if (
        !part ||
        /[/\\]/.test(part) ||
        controlCharacter.test(part) ||
        /^\.git$/i.test(part)
      )
        return;

      if (part === ".") continue;
      if (part === "..") {
        if (parts.length === 0) return;
        parts.pop();
      } else {
        parts.push(part);
      }
    }

    const path = parts.join("/");
    const fragment =
      fragmentStart === -1
        ? ""
        : decodeURIComponent(destination.slice(fragmentStart + 1));
    if (controlCharacter.test(fragment)) return;
    return fragment ? { path, fragment } : { path };
  } catch {
    return;
  }
}
