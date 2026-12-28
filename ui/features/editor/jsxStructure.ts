import { typescript as ts } from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";
import {
  JsxStructureLimit,
  MAX_JSX_STRUCTURE_DEPTH,
  MAX_JSX_STRUCTURE_PATH_CODE_UNITS,
} from "./jsxStructureLimits.ts";
import type { Navigation } from "./structureTree.ts";

export function jsxStructure(path: string, text: string): Navigation[] | null {
  if (!text.includes("<")) return [];
  let remaining = MAX_JSX_STRUCTURE_PATH_CODE_UNITS;
  try {
    const source = ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      false,
      /\.tsx$/i.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.JSX,
    );
    type Node = typeof source;

    function nameOf(node: Node): string {
      if (ts.isIdentifier(node)) return node.text;
      if (ts.isPropertyAccessExpression(node))
        return `${nameOf(node.expression)}.${nameOf(node.name)}`;
      if (ts.isJsxNamespacedName(node))
        return `${nameOf(node.namespace)}:${nameOf(node.name)}`;
      return text.slice(node.getStart(source), node.end);
    }

    function collect(
      parent: Node,
      depth: number,
      pathCodeUnits: number,
    ): Navigation[] {
      const symbols: Navigation[] = [];
      parent.forEachChild(function visit(node) {
        const tag = ts.isJsxElement(node)
          ? node.openingElement.tagName
          : ts.isJsxSelfClosingElement(node)
            ? node.tagName
            : undefined;
        if (tag) {
          const name = nameOf(tag);
          if (name) append(node, tag, `<${name}>`, "jsx");
          return;
        }
        if (ts.isJsxFragment(node)) {
          append(node, node.openingFragment, "<>", "jsx");
          return;
        }
        if (ts.isJsxAttribute(node)) {
          append(node, node.name, nameOf(node.name), "jsx prop");
          return;
        }
        node.forEachChild(visit);
      });

      function append(
        node: Node,
        name: Node,
        label: string,
        kind: "jsx" | "jsx prop",
      ) {
        if (kind === "jsx" && depth >= MAX_JSX_STRUCTURE_DEPTH)
          throw new JsxStructureLimit();
        const nextPathCodeUnits =
          pathCodeUnits + JSON.stringify([kind, label]).length;
        const children = collect(node, depth + 1, nextPathCodeUnits);
        if (kind === "jsx prop" && !children.length) return;
        remaining -= nextPathCodeUnits;
        if (remaining < 0) throw new JsxStructureLimit();
        const start = node.getStart(source);
        const nameStart = name.getStart(source);
        symbols.push({
          text: label,
          kind,
          spans: [{ start, length: node.end - start }],
          nameSpan: { start: nameStart, length: name.end - nameStart },
          childItems: children,
        });
      }
      return symbols;
    }

    return collect(source, 0, 0);
  } catch (error) {
    if (error instanceof JsxStructureLimit || error instanceof RangeError)
      return null;
    throw error;
  }
}
