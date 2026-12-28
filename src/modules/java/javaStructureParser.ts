export const JAVA_STRUCTURE_INPUT_MAX_BYTES = 512 * 1024;
const FIELD_SYMBOL_KIND = 8;

export type JavaDeclaration = {
  name: string;
  kind: number;
  start: number;
  end: number;
  children: JavaDeclaration[];
};

export type JavaStructureResult =
  | { kind: "declarations"; declarations: JavaDeclaration[] }
  | { kind: "syntax" | "limit" | "jdk" };

export function readJavaStructure(
  output: string,
  sourceLength: number,
): JavaStructureResult {
  const [status, ...rows] = output.replace(/\r?\n$/, "").split(/\r?\n/);
  if (status === "syntax" && !rows.length) return { kind: "syntax" };
  const invalidOutput = () => Error("Java の構造を読み取れませんでした。");
  if (status !== "declarations") throw invalidOutput();

  const declarations: JavaDeclaration[] = [];
  const ancestors: JavaDeclaration[] = [];
  for (const row of rows) {
    const fields = /^([0-9]+)\t([5689])\t([0-9]+)\t([0-9]+)\t([^\t]+)$/.exec(
      row,
    );
    if (!fields) throw invalidOutput();
    const [, depthText, kindText, startText, endText, name] = fields;
    const depth = Number(depthText);
    const start = Number(startText);
    const end = Number(endText);
    if (depth > ancestors.length || start >= end || end > sourceLength)
      throw invalidOutput();
    const parent = ancestors[depth - 1];
    if (
      parent &&
      (parent.kind !== 5 || start < parent.start || end > parent.end)
    )
      throw invalidOutput();
    const declaration = {
      name,
      kind: Number(kindText),
      start,
      end,
      children: [],
    };
    const siblings = parent?.children ?? declarations;
    const previous = siblings.at(-1);
    if (
      declaration.kind === FIELD_SYMBOL_KIND &&
      previous?.kind === FIELD_SYMBOL_KIND &&
      previous.start === start
    ) {
      previous.name += `, ${name}`;
      previous.end = Math.max(previous.end, end);
      continue;
    }
    siblings.push(declaration);
    ancestors.length = depth;
    ancestors.push(declaration);
  }

  return { kind: "declarations", declarations };
}

export const javaStructureParser = String.raw`
class JavaStructureParser {
  private final CompilationUnitTree unit;
  private final SourcePositions positions;
  private final int sourceLength;

  JavaStructureParser(CompilationUnitTree unit, SourcePositions positions, int sourceLength) {
    this.unit = unit;
    this.positions = positions;
    this.sourceLength = sourceLength;
  }

  void printDeclarations() {
    for (var declaration : unit.getTypeDecls()) {
      if (declaration instanceof ClassTree type) printType(type, 0);
    }
  }

  // Kind values match the document symbol kinds used by the structure tree.
  private void printType(ClassTree type, int depth) {
    var name = type.getSimpleName();
    if (!printDeclaration(type, depth, 5, name)) return;
    for (var member : type.getMembers()) {
      if (member instanceof ClassTree nested) {
        printType(nested, depth + 1);
      } else if (member instanceof MethodTree method) {
        if (method.getReturnType() == null) {
          printDeclaration(method, depth + 1, 9, name);
        } else {
          printDeclaration(method, depth + 1, 6, method.getName());
        }
      } else if (member instanceof VariableTree field) {
        printDeclaration(field, depth + 1, 8, field.getName());
      }
    }
  }

  private boolean printDeclaration(Tree declaration, int depth, int kind, CharSequence name) {
    long start = positions.getStartPosition(unit, declaration);
    long end = positions.getEndPosition(unit, declaration);
    if (start == Diagnostic.NOPOS || end == Diagnostic.NOPOS || start >= end ||
        end > sourceLength || name.length() == 0) return false;
    System.out.println(depth + "\t" + kind + "\t" + start + "\t" + end + "\t" + name);
    return true;
  }
}
`;
