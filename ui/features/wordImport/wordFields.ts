import { serializeToWellFormedString, type Element } from "slimdom";
export const WORD_NAMESPACE =
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export const STRICT_WORD_NAMESPACE =
  "http://purl.oclc.org/ooxml/wordprocessingml/main";

export function normalizeWordFields(root: Element) {
  const document = root.ownerDocument;
  if (!document) throw new Error();
  let changed = false;
  let missingCells = 0;
  for (const namespace of [WORD_NAMESPACE, STRICT_WORD_NAMESPACE]) {
    // Mammoth skips these containers. Only keep field results and the base of ruby text.
    for (const tag of ["fldSimple", "ruby"]) {
      for (const field of Array.from(
        root.getElementsByTagNameNS(namespace, tag),
      ).reverse()) {
        const parent = field.parentNode;
        const content =
          tag === "ruby"
            ? Array.from(field.children).find(
                (child) =>
                  child.namespaceURI === namespace &&
                  child.localName === "rubyBase",
              )
            : field;
        if (!parent || !content) throw new Error();
        while (content.firstChild)
          parent.insertBefore(content.firstChild, field);
        parent.removeChild(field);
        changed = true;
      }
    }
    for (const cr of Array.from(root.getElementsByTagNameNS(namespace, "cr"))) {
      cr.replaceWith(document.createElementNS(namespace, "w:br"));
      changed = true;
    }
    // Omitting leading cells would move the first value under the wrong heading.
    for (const offset of Array.from(
      root.getElementsByTagNameNS(namespace, "gridBefore"),
    )) {
      const row = offset.parentElement?.parentElement;
      if (row?.localName !== "tr") continue;
      const count = Number(offset.getAttributeNS(namespace, "val"));
      missingCells += count;
      if (!Number.isSafeInteger(count) || count < 0 || missingCells > 10_000)
        throw new RangeError();
      const first =
        Array.from(row.children).find((child) => child.localName === "tc") ??
        null;
      for (let i = 0; i < count; i++) {
        const cell = document.createElementNS(namespace, "w:tc");
        cell.append(document.createElementNS(namespace, "w:p"));
        row.insertBefore(cell, first);
      }
      offset.remove();
      changed = true;
    }
    // Mammoth 1.13.1 は Word の旧フォームで off をチェック済みとして読む。
    for (const checkbox of Array.from(
      root.getElementsByTagNameNS(namespace, "checkBox"),
    )) {
      for (const value of Array.from(checkbox.children)) {
        if (
          value.namespaceURI !== namespace ||
          !["checked", "default"].includes(value.localName)
        )
          continue;
        const attribute = value.getAttributeNodeNS(namespace, "val");
        if (attribute?.value === "off") {
          attribute.value = "0";
          changed = true;
        }
      }
    }
  }
  if (changed) return serializeToWellFormedString(root);
}
