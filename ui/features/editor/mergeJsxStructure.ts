import type { Navigation } from "./structureTree.ts";

type Span = Navigation["spans"][number];

function indexBySpan(nodes: Navigation[]) {
  let furthestEnd = 0;
  const spans = nodes
    .flatMap((node) =>
      node.spans.map(({ start, length }) => ({
        node,
        start,
        end: start + length,
      })),
    )
    .sort((left, right) => left.start - right.start || right.end - left.end)
    .map((span) => {
      furthestEnd = Math.max(furthestEnd, span.end);
      return { ...span, furthestEnd };
    });

  return ({ start, length }: Span) => {
    let low = 0;
    let high = spans.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (spans[middle].start <= start) low = middle + 1;
      else high = middle;
    }
    const end = start + length;
    for (
      let index = low - 1;
      index >= 0 && spans[index].furthestEnd >= end;
      index--
    ) {
      if (spans[index].end >= end) return spans[index].node;
    }
  };
}

export function mergeJsxStructure(
  declarations: Navigation[],
  jsx: Navigation[],
): Navigation[] {
  if (!jsx.length) return declarations;
  if (!declarations.length) return jsx;

  const jsxByDeclaration = new Map<Navigation, Navigation[]>();
  const topJsx: Navigation[] = [];
  const containingDeclaration = indexBySpan(declarations);
  for (const tag of jsx) {
    const owner = containingDeclaration(tag.spans[0]);
    if (!owner) topJsx.push(tag);
    else {
      const children = jsxByDeclaration.get(owner);
      if (children) children.push(tag);
      else jsxByDeclaration.set(owner, [tag]);
    }
  }

  const declarationsByJsx = new Map<Navigation, Navigation[]>();
  const merged: Navigation[] = [];
  const containingJsx = indexBySpan(topJsx);
  for (const declaration of declarations) {
    const children = jsxByDeclaration.get(declaration);
    if (children) {
      merged.push({
        ...declaration,
        childItems: mergeJsxStructure(declaration.childItems ?? [], children),
      });
      continue;
    }
    const owner = containingJsx(declaration.spans[0]);
    if (
      owner &&
      declaration.spans.every((span) => containingJsx(span) === owner)
    ) {
      const nestedDeclarations = declarationsByJsx.get(owner);
      if (nestedDeclarations) nestedDeclarations.push(declaration);
      else declarationsByJsx.set(owner, [declaration]);
    } else merged.push(declaration);
  }

  for (const tag of topJsx) {
    const nestedDeclarations = declarationsByJsx.get(tag);
    merged.push(
      nestedDeclarations
        ? {
            ...tag,
            childItems: mergeJsxStructure(
              nestedDeclarations,
              tag.childItems ?? [],
            ),
          }
        : tag,
    );
  }
  return merged;
}
