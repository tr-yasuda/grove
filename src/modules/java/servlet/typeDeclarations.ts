import { z } from "zod";

const positiveInteger = z
  .string()
  .regex(/^\d+$/u)
  .transform(Number)
  .pipe(z.int().positive());
const row = z.tuple([
  z
    .base64()
    .transform((value) => Buffer.from(value, "base64").toString("utf8"))
    .pipe(z.string().min(1)),
  positiveInteger,
  positiveInteger,
]);

export function readJavaTypeDeclarations(output: string) {
  if (output.trimEnd() === "syntax") return undefined;
  return output
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => {
      const [name, lineNumber, column] = row.parse(line.split("\t"));
      return { name, line: lineNumber, column };
    });
}

export const javaTypeDeclarations = String.raw`
class JavaTypeDeclarations {
  static void print(CompilationUnitTree unit, SourcePositions positions) {
    String namespace = unit.getPackageName() == null ? "" : unit.getPackageName() + ".";
    printTypes(unit, positions, unit.getTypeDecls(), namespace);
  }

  private static void printTypes(CompilationUnitTree unit, SourcePositions positions,
      List<? extends Tree> trees, String prefix) {
    for (Tree tree : trees) {
      if (!(tree instanceof ClassTree type)) continue;
      String binaryName = prefix + type.getSimpleName();
      long start = positions.getStartPosition(unit, type);
      var lineMap = unit.getLineMap();
      long line = lineMap.getLineNumber(start);
      long column = start - lineMap.getStartPosition(line) + 1;
      String encoded = Base64.getEncoder().encodeToString(binaryName.getBytes(StandardCharsets.UTF_8));
      System.out.println(encoded + "\t" + line + "\t" + column);
      printTypes(unit, positions, type.getMembers(), binaryName + "$");
    }
  }
}
`;
