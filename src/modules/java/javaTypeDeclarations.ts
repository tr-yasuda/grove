import { z } from "zod";

const positiveInteger = z
  .string()
  .regex(/^\d+$/u)
  .transform(Number)
  .pipe(z.int().positive());
const encodedName = z
  .base64()
  .transform((value) => Buffer.from(value, "base64").toString("utf8"))
  .pipe(z.string().min(1));
const row = z.tuple([
  encodedName,
  encodedName,
  positiveInteger,
  positiveInteger,
]);

export function readJavaTypeDeclarations(output: string) {
  if (output.trimEnd() === "syntax") return undefined;
  return output
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => {
      const [binaryName, canonicalName, lineNumber, column] = row.parse(
        line.split("\t"),
      );
      return { binaryName, canonicalName, line: lineNumber, column };
    });
}

export const javaTypeDeclarations = String.raw`
class JavaTypeDeclarations {
  static void print(CompilationUnitTree unit, SourcePositions positions) {
    String namespace = packagePrefix(unit.getPackageName());
    printTypes(unit, positions, unit.getTypeDecls(), namespace, namespace);
  }

  private static String packagePrefix(ExpressionTree name) {
    if (name == null) return "";
    // javac の Tree.toString() は Unicode 文字をエスケープする。識別子から元の名前を読む。
    var parts = new ArrayDeque<String>();
    while (name instanceof MemberSelectTree member) {
      parts.addFirst(member.getIdentifier().toString());
      name = member.getExpression();
    }
    if (!(name instanceof IdentifierTree first))
      throw new IllegalArgumentException("Unexpected Java package name tree");
    parts.addFirst(first.getName().toString());
    return String.join(".", parts) + ".";
  }

  private static void printTypes(CompilationUnitTree unit, SourcePositions positions,
      List<? extends Tree> trees, String binaryPrefix, String canonicalPrefix) {
    for (Tree tree : trees) {
      if (!(tree instanceof ClassTree type)) continue;
      String binaryName = binaryPrefix + type.getSimpleName();
      String canonicalName = canonicalPrefix + type.getSimpleName();
      long start = positions.getStartPosition(unit, type);
      var lineMap = unit.getLineMap();
      long line = lineMap.getLineNumber(start);
      long column = start - lineMap.getStartPosition(line) + 1;
      var encoder = Base64.getEncoder();
      String encodedBinary = encoder.encodeToString(binaryName.getBytes(StandardCharsets.UTF_8));
      String encodedCanonical = encoder.encodeToString(canonicalName.getBytes(StandardCharsets.UTF_8));
      System.out.println(encodedBinary + "\t" + encodedCanonical + "\t" + line + "\t" + column);
      printTypes(unit, positions, type.getMembers(), binaryName + "$", canonicalName + ".");
    }
  }
}
`;
