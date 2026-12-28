import {
  typescript as ts,
  type CompilerNode,
  type CompilerSource,
  type CompilerSymbol,
} from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";

import { propertyUses } from "./symbolRenamePropertyUses.ts";

type LanguageService = ReturnType<typeof ts.createLanguageService>;
type Program = NonNullable<ReturnType<LanguageService["getProgram"]>>;
type Checker = ReturnType<Program["getTypeChecker"]>;

export type RenameEdit = {
  start: number;
  before: string;
  after: string;
  nameOffset: number;
};
type Change = RenameEdit & { editedStart: number; editedEnd: number };

function applyEdits(source: string, edits: readonly RenameEdit[]) {
  const changes: Change[] = [];
  const parts: string[] = [];
  let previous = 0;
  let delta = 0;
  for (const edit of edits.toSorted(
    (first, second) => first.start - second.start,
  )) {
    if (edit.start < previous || !edit.before) return;
    parts.push(source.slice(previous, edit.start), edit.after);
    const editedStart = edit.start + delta;
    changes.push({
      ...edit,
      editedStart,
      editedEnd: editedStart + edit.after.length,
    });
    previous = edit.start + edit.before.length;
    delta += edit.after.length - edit.before.length;
  }
  parts.push(source.slice(previous));
  return { text: parts.join(""), changes };
}

function editedOffset(offset: number, changes: readonly Change[]) {
  let delta = 0;
  for (const change of changes) {
    if (offset === change.start) return change.editedStart + change.nameOffset;
    if (offset < change.start) break;
    delta += change.after.length - change.before.length;
  }
  return offset + delta;
}

function originalOffset(offset: number, changes: readonly Change[]) {
  let delta = 0;
  for (const change of changes) {
    if (offset < change.editedStart) break;
    if (offset < change.editedEnd) return change.start;
    delta += change.after.length - change.before.length;
  }
  return offset - delta;
}

function namedNodes(source: CompilerSource, names: ReadonlySet<string>) {
  const nodes = new Map<number, CompilerNode>();
  function visit(node: CompilerNode) {
    if (ts.isIdentifier(node) && names.has(node.text))
      nodes.set(node.getStart(source), node);
    if (ts.isStringLiteralLike(node) && names.has(node.text))
      nodes.set(node.getStart(source) + 1, node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return nodes;
}

function boundSymbol(checker: Checker, node: CompilerNode) {
  const parent = node.parent;
  if (
    parent &&
    ts.isShorthandPropertyAssignment(parent) &&
    parent.name === node
  )
    return checker.getShorthandAssignmentValueSymbol(parent);
  return checker.getSymbolAtLocation(node);
}

function declarationKeys(
  symbol: CompilerSymbol | undefined,
  mapPosition: (file: string, position: number) => number,
) {
  return (
    symbol?.declarations
      ?.map((declaration) => {
        const source = declaration.getSourceFile();
        return JSON.stringify([
          source.fileName,
          mapPosition(source.fileName, declaration.getStart(source)),
        ]);
      })
      .sort() ?? []
  );
}

function binding(
  checker: Checker,
  symbol: CompilerSymbol | undefined,
  mapPosition: (file: string, position: number) => number,
) {
  const declarations = declarationKeys(symbol, mapPosition);
  const alias =
    symbol && symbol.flags & ts.SymbolFlags.Alias
      ? declarationKeys(checker.getAliasedSymbol(symbol), mapPosition)
      : undefined;
  return {
    known: declarations.length > 0 && (alias === undefined || alias.length > 0),
    key: JSON.stringify([declarations, alias]),
  };
}

function introducesErrors(
  oldService: LanguageService,
  newService: LanguageService,
  file: string,
  mapPosition: (file: string, position: number) => number,
) {
  const previous = new Set(
    [
      ...oldService.getSyntacticDiagnostics(file),
      ...oldService.getSemanticDiagnostics(file),
    ]
      .filter(({ category }) => category === 1)
      .map(({ code, start }) => `${code}:${start}`),
  );
  return [
    ...newService.getSyntacticDiagnostics(file),
    ...newService.getSemanticDiagnostics(file),
  ]
    .filter(({ category }) => category === 1)
    .some(
      ({ code, start }) =>
        !previous.has(
          `${code}:${start === undefined ? start : mapPosition(file, start)}`,
        ),
    );
}

export function keepsRenameBindings(
  current: LanguageService,
  createEditedService: (edited: ReadonlyMap<string, string>) => LanguageService,
  sources: ReadonlyMap<string, string | null>,
  edits: ReadonlyMap<string, readonly RenameEdit[]>,
  oldName: string,
  name: string,
) {
  const program = current.getProgram();
  if (!program) return false;
  const texts = new Map<string, string>();
  const changesByFile = new Map<string, Change[]>();
  for (const [file, fileEdits] of edits) {
    const source = sources.get(file);
    const edit =
      typeof source === "string" ? applyEdits(source, fileEdits) : undefined;
    if (!edit) return false;
    texts.set(file, edit.text);
    changesByFile.set(file, edit.changes);
  }

  const edited = createEditedService(texts);
  try {
    const next = edited.getProgram();
    if (!next) return false;
    const before = program.getTypeChecker();
    const after = next.getTypeChecker();
    const names = new Set([oldName, name]);
    const originalPosition = (file: string, offset: number) =>
      originalOffset(offset, changesByFile.get(file) ?? []);
    for (const file of sources.keys()) {
      const originalSource = program.getSourceFile(file);
      const editedSource = next.getSourceFile(file);
      if (!originalSource || !editedSource) return false;
      const oldNodes = namedNodes(originalSource, names);
      const newNodes = namedNodes(editedSource, names);
      const changes = changesByFile.get(file) ?? [];
      const editsAt = new Map(changes.map((change) => [change.start, change]));

      if (changes.some(({ start }) => !oldNodes.has(start))) return false;
      for (const [offset, node] of oldNodes) {
        const replacement = editsAt.get(offset);
        const oldParent = node.parent;
        const oldSymbol =
          replacement &&
          oldParent &&
          ts.isExportSpecifier(oldParent) &&
          !oldParent.propertyName &&
          replacement.nameOffset === 0 &&
          replacement.after !== name
            ? before.getExportSpecifierLocalTargetSymbol(oldParent)
            : boundSymbol(before, node);
        const newNode = newNodes.get(editedOffset(offset, changes));
        if (!newNode) return false;
        const oldBinding = binding(
          before,
          oldSymbol,
          (_file, offset) => offset,
        );
        const newBinding = binding(
          after,
          boundSymbol(after, newNode),
          originalPosition,
        );
        if (
          oldBinding.key !== newBinding.key ||
          (replacement && !oldBinding.known)
        )
          return false;
      }
      const propertiesBefore = propertyUses(originalSource, before, names);
      const propertiesAfter = propertyUses(editedSource, after, names);
      const relevantOffsets = new Set([
        ...propertiesBefore.keys(),
        ...[...propertiesAfter.keys()].map((offset) =>
          originalPosition(file, offset),
        ),
      ]);
      for (const offset of relevantOffsets) {
        const previousProperties = propertiesBefore.get(offset);
        const currentProperties = propertiesAfter.get(
          editedOffset(offset, changes),
        );
        const propertyKeys = new Set([
          ...(previousProperties?.keys() ?? []),
          ...(currentProperties?.keys() ?? []),
        ]);
        for (const key of propertyKeys) {
          const previous = [...(previousProperties?.get(key) ?? [])]
            .map(
              (symbol) =>
                binding(before, symbol, (_file, position) => position).key,
            )
            .sort();
          const current = [...(currentProperties?.get(key) ?? [])]
            .map((symbol) => binding(after, symbol, originalPosition).key)
            .sort();
          if (
            previous.length !== current.length ||
            previous.some((binding, index) => binding !== current[index])
          )
            return false;
        }
      }
      if (introducesErrors(current, edited, file, originalPosition))
        return false;
    }
    return true;
  } finally {
    edited.dispose();
  }
}
