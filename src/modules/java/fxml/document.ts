import { parseXmlDocument } from "slimdom";

export const MAX_FXML_SOURCE_BYTES = 512 * 1024;

const javaIdentifier = String.raw`[$_\p{ID_Start}\p{Sc}\p{Pc}][$\p{ID_Continue}\p{Sc}\p{Pc}]*`;
export const fxmlControllerName = new RegExp(
  `^${javaIdentifier}(?:\\.${javaIdentifier})*$`,
  "u",
);
const methodReference = new RegExp(`^#(${javaIdentifier})$`, "u");
const MAX_FXML_ACTIONS = 512;

const fxmlNamespace = /^http:\/\/javafx\.com\/fxml(?:\/\d+)?$/;
function excludesDocumentType(source: string) {
  const markupStart = /<!--|<!\[CDATA\[|<\?|<!DOCTYPE/g;
  for (
    let match = markupStart.exec(source);
    match;
    match = markupStart.exec(source)
  ) {
    if (match[0] === "<!DOCTYPE") return false;
    const terminator =
      match[0] === "<!--" ? "-->" : match[0] === "<?" ? "?>" : "]]>";
    const end = source.indexOf(terminator, markupStart.lastIndex);
    if (end === -1) return false;
    markupStart.lastIndex = end + terminator.length;
  }
  return true;
}

export function readFxmlReferences(source: string) {
  if (Buffer.byteLength(source) > MAX_FXML_SOURCE_BYTES)
    return { kind: "tooLarge" } as const;
  if (!excludesDocumentType(source)) return { kind: "syntax" } as const;
  let document;
  try {
    document = parseXmlDocument(source);
  } catch {
    return { kind: "syntax" } as const;
  }
  const root = document.documentElement;
  const attribute = root?.getAttributeNode("fx:controller");
  if (!root || !attribute) return { kind: "noController" } as const;
  if (
    !fxmlNamespace.test(attribute.namespaceURI ?? "") ||
    !fxmlControllerName.test(attribute.value)
  )
    return { kind: "syntax" } as const;
  const actions: { element: string; id: string | null; name: string }[] = [];
  for (const element of [root, ...root.getElementsByTagName("*")]) {
    const value = element.getAttribute("onAction");
    if (!value) continue;
    const name = methodReference.exec(value)?.[1];
    if (!name) continue;
    if (actions.length === MAX_FXML_ACTIONS)
      return { kind: "tooManyActions" } as const;
    actions.push({
      element: element.tagName,
      id: element.getAttribute("fx:id"),
      name,
    });
  }
  return { kind: "controller", name: attribute.value, actions } as const;
}
