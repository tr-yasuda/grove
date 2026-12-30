export const javaLiteralCursor = String.raw`
  record SourceCursor(String text, int cursor) {}

  static int decodedCursor(String literal, String expression, int cursor) {
    var translated = translateUnicode(new SourceCursor(literal, cursor));
    var text = translated.text();
    var contents = text.startsWith("\"\"\"")
        ? textBlockContents(translated)
        : new SourceCursor(text.substring(1, text.length() - 1), translated.cursor() - 1);
    String value = contents.text();
    int selected = contents.cursor();
    if (selected < 0) return -1;
    try {
      // javac can fold string concatenation into a single LiteralTree.
      if (!value.translateEscapes().equals(expression)) return -1;
    } catch (IllegalArgumentException invalidEscape) {
      return -1;
    }
    int offset = 0;
    for (int index = 0; index < value.length();) {
      int end = index + 1;
      boolean continuedLine = false;
      if (value.charAt(index) == '\\') {
        char escaped = value.charAt(end++);
        continuedLine = escaped == '\n';
        if (escaped >= '0' && escaped <= '7') {
          int limit = Math.min(value.length(), end + (escaped <= '3' ? 2 : 1));
          while (end < limit && value.charAt(end) >= '0' && value.charAt(end) <= '7') end++;
        }
      }
      if (selected < end) return continuedLine ? -1 : offset;
      if (!continuedLine) offset++;
      index = end;
    }
    return -1;
  }

  static SourceCursor translateUnicode(SourceCursor source) {
    String text = source.text();
    var translated = new StringBuilder(text.length());
    var escape = java.util.regex.Pattern.compile("\\\\u+[0-9a-fA-F]{4}").matcher(text);
    int cursor = -1;
    int backslashes = 0;
    boolean previousWasEscape = false;
    for (int index = 0; index < text.length();) {
      char character = text.charAt(index);
      int end = index + 1;
      boolean eligible = character == '\\' && (previousWasEscape || backslashes % 2 == 0);
      previousWasEscape = eligible && escape.region(index, text.length()).lookingAt();
      if (previousWasEscape) {
        end = escape.end();
        character = (char) Integer.parseInt(text.substring(end - 4, end), 16);
      }
      if (index <= source.cursor() && source.cursor() < end) cursor = translated.length();
      translated.append(character);
      backslashes = character == '\\' ? backslashes + 1 : 0;
      index = end;
    }
    return new SourceCursor(translated.toString(), cursor);
  }

  static SourceCursor textBlockContents(SourceCursor source) {
    String text = source.text().replace("\r\n", "\n").replace('\r', '\n');
    int cursor = source.text().substring(0, source.cursor()).replace("\r\n", "\n").length();
    int firstLine = text.indexOf('\n') + 1;
    String body = text.substring(firstLine, text.length() - 3);
    String stripped = body.stripIndent();
    String[] lines = body.split("\n", -1);
    String[] strippedLines = stripped.split("\n", -1);
    int lineStart = firstLine;
    int strippedStart = 0;
    for (int line = 0; line < lines.length; line++) {
      String before = lines[line];
      String after = strippedLines[line];
      if (cursor <= lineStart + before.length()) {
        int indentation = before.length() - before.stripLeading().length()
            - (after.length() - after.stripLeading().length());
        int column = cursor - lineStart - indentation;
        if (column >= 0 && column < after.length()) return new SourceCursor(stripped, strippedStart + column);
        if (cursor == lineStart + before.length() && line + 1 < lines.length) {
          return new SourceCursor(stripped, strippedStart + after.length());
        }
        break;
      }
      lineStart += before.length() + 1;
      strippedStart += after.length() + 1;
    }
    return new SourceCursor(stripped, -1);
  }
`;
