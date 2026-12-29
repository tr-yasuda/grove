export const javaFieldPosition = String.raw`
class JavaFieldPosition {
  static long start(CompilationUnitTree unit, SourcePositions positions, String source,
      VariableTree field, VariableTree previous) {
    long start = positions.getStartPosition(unit, field);
    if (previous == null || positions.getStartPosition(unit, previous) != start) return start;

    // Javac uses the same start offset for comma-separated declarators.
    long previousEnd = positions.getEndPosition(unit, previous);
    if (previousEnd <= start || previousEnd >= source.length()) return Diagnostic.NOPOS;
    int offset = (int) previousEnd;
    if (source.charAt(offset) == ',') offset++;
    offset = nextToken(source, offset);
    if (offset < 0) return Diagnostic.NOPOS;
    // Unicode escapes can change comment and identifier boundaries before tokenization.
    String name = field.getName().toString();
    if (source.substring((int) previousEnd, offset).contains("\\u") || !source.startsWith(name, offset))
      return Diagnostic.NOPOS;
    int nameEnd = offset + name.length();
    if (nameEnd < source.length()
        && (Character.isJavaIdentifierPart(source.codePointAt(nameEnd)) || source.charAt(nameEnd) == '\\'))
      return Diagnostic.NOPOS;
    return offset;
  }

  static int nextToken(String source, int offset) {
    while (offset < source.length()) {
      if (Character.isWhitespace(source.charAt(offset))) {
        offset++;
      } else if (source.startsWith("/*", offset)) {
        int end = source.indexOf("*/", offset + 2);
        if (end < 0) return -1;
        offset = end + 2;
      } else if (source.startsWith("//", offset)) {
        while (offset < source.length()
            && source.charAt(offset) != '\r' && source.charAt(offset) != '\n') offset++;
      } else {
        break;
      }
    }
    return offset;
  }
}
`;
