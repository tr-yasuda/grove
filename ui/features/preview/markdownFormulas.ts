import { escapeText } from "entities";
import { readMathMarkup } from "./mathMarkup.ts";
import { renderMath } from "./renderMath.ts";
import {
  type MathFormula,
  MAX_MATH_FORMULAS,
  MAX_MATH_FORMULA_SOURCE_CODE_UNITS,
  MAX_MATH_SOURCE_CODE_UNITS,
} from "./mathLimits.ts";

type FormulaSlot = { element: HTMLElement; formula: MathFormula };

export function formulaSlots(marker: string) {
  const formulas = new Map<string, MathFormula>();
  let total = 0;

  function placeholder(tex: string, display: boolean, raw: string) {
    const tag = display ? "div" : "span";
    const source = escapeText(raw);
    if (
      formulas.size >= MAX_MATH_FORMULAS ||
      tex.length > MAX_MATH_FORMULA_SOURCE_CODE_UNITS ||
      total + tex.length > MAX_MATH_SOURCE_CODE_UNITS
    )
      return display ? `<pre>${source}</pre>` : `<span>${source}</span>`;
    total += tex.length;
    const id = `${marker}-${formulas.size}`;
    formulas.set(id, { tex, display });
    return `<${tag} data-markdown-formula="${id}">${source}</${tag}>`;
  }

  function collect(content: HTMLElement) {
    const slots: FormulaSlot[] = [];
    for (const element of content.querySelectorAll<HTMLElement>(
      "[data-markdown-formula]",
    )) {
      const id = element.dataset.markdownFormula ?? "";
      element.removeAttribute("data-markdown-formula");
      const formula = formulas.get(id);
      if (!formula || element.closest("[hidden]")) continue;
      formulas.delete(id);
      if (formula.display)
        element.className = "my-2 overflow-x-auto py-1 whitespace-pre-wrap";
      slots.push({ element, formula });
    }
    return slots;
  }
  return { placeholder, collect };
}

// Limit XML parsing and insertion between paints for documents with many equations.
const formulasPerFrame = 16;
export function displayFormulas(slots: FormulaSlot[]) {
  if (!slots.length) return;
  const controller = new AbortController();
  const { signal } = controller;
  let frame: number | undefined;
  void renderMath(
    slots.map((slot) => slot.formula),
    signal,
  ).then(
    (results) => {
      let index = 0;
      function insertBatch() {
        if (signal.aborted) return;
        const end = Math.min(index + formulasPerFrame, slots.length);
        for (; index < end; index++) {
          const markup = results[index];
          if (!markup) continue;
          const math = readMathMarkup(markup);
          if (math) slots[index].element.replaceChildren(math);
        }
        if (index < slots.length) frame = requestAnimationFrame(insertBatch);
      }
      insertBatch();
    },
    () => {
      // The escaped TeX already occupies each slot, including when rendering times out.
    },
  );
  return () => {
    controller.abort();
    if (frame !== undefined) cancelAnimationFrame(frame);
  };
}
