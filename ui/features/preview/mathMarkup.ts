const mathNamespace = "http://www.w3.org/1998/Math/MathML";
// Chromium ignores menclose, which would make a cancelled term look active.
const mathElements = new Set([
  "math",
  "semantics",
  "annotation",
  "mrow",
  "mi",
  "mn",
  "mo",
  "mtext",
  "mspace",
  "mfrac",
  "msqrt",
  "mroot",
  "msub",
  "msup",
  "msubsup",
  "munder",
  "mover",
  "munderover",
  "mstyle",
  "mpadded",
  "mphantom",
  "mtable",
  "mtr",
  "mtd",
  "mmultiscripts",
  "mprescripts",
  "none",
]);
const mathAttributes = new Set([
  "xmlns",
  "display",
  "encoding",
  "displaystyle",
  "scriptlevel",
  "mathvariant",
  "stretchy",
  "symmetric",
  "fence",
  "separator",
  "accent",
  "accentunder",
  "largeop",
  "movablelimits",
  "form",
  "linethickness",
  "width",
  "height",
  "depth",
  "minsize",
  "maxsize",
  "lspace",
  "rspace",
  "voffset",
  "rowspacing",
  "columnalign",
  "columnspacing",
  "rowalign",
  "rowspan",
  "columnspan",
  "mathsize",
]);

export function readMathMarkup(markup: string) {
  if (
    !markup.startsWith("<math ") ||
    markup.includes("<!") ||
    markup.includes("<?")
  )
    return;
  const root = new DOMParser().parseFromString(
    markup,
    "application/xml",
  ).documentElement;
  if (root.localName !== "math") return;
  for (const element of [root, ...root.querySelectorAll("*")]) {
    if (
      element.namespaceURI !== mathNamespace ||
      !mathElements.has(element.localName)
    )
      return;
    for (const attribute of element.attributes) {
      if (!mathAttributes.has(attribute.name)) return;
      // Chromium only applies the normal variant to mi. Losing bold or double-struck changes meaning.
      if (
        attribute.name === "mathvariant" &&
        (attribute.value !== "normal" || element.localName !== "mi")
      )
        return;
    }
  }
  // TeX already remains in the source. Keeping its annotation can duplicate it in a text selection.
  root.querySelector("annotation")?.remove();
  return document.importNode(root, true);
}
