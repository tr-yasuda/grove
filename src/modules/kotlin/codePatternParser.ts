import {
  KOTLIN_PATTERN_MAX_MATCHES,
  KOTLIN_PATTERN_MAX_QUERY_BYTES,
  KOTLIN_PATTERN_MAX_SOURCE_BYTES,
} from "./codePatternContract.ts";

export const kotlinCodePatternParser = String.raw`
import com.intellij.lang.ASTNode;
import com.intellij.openapi.util.Disposer;
import com.intellij.psi.PsiComment;
import com.intellij.psi.PsiElement;
import com.intellij.psi.TokenType;
import com.intellij.psi.util.PsiTreeUtil;
import org.jetbrains.kotlin.cli.CompilerConfigurationCreationKt;
import org.jetbrains.kotlin.cli.jvm.compiler.EnvironmentConfigFiles;
import org.jetbrains.kotlin.cli.jvm.compiler.KotlinCoreEnvironment;
import org.jetbrains.kotlin.config.CompilerConfiguration;
import org.jetbrains.kotlin.lexer.KotlinLexer;
import org.jetbrains.kotlin.lexer.KtTokens;
import org.jetbrains.kotlin.psi.*;
import java.io.DataInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;

@SuppressWarnings("deprecation")
class GroveKotlinPattern {
  private static final int MAX_MATCHES = ${KOTLIN_PATTERN_MAX_MATCHES};
  private static final Pattern HOLE = Pattern.compile("[$]([_\\p{L}][_\\p{L}\\p{Nd}]*)[$]");

  private record Source(String text, int[] originalOffsets) {
    static Source normalize(String text) {
      var normalized = new StringBuilder(text.length());
      int[] offsets = new int[text.length() + 1];
      for (int index = text.startsWith("\uFEFF") ? 1 : 0; index < text.length(); index++) {
        offsets[normalized.length()] = index;
        char value = text.charAt(index);
        if (value == '\r' && index + 1 < text.length() && text.charAt(index + 1) == '\n') index++;
        normalized.append(value == '\r' ? '\n' : value);
      }
      offsets[normalized.length()] = text.length();
      return new Source(normalized.toString(), offsets);
    }
  }

  private record Span(int start, int end) {}
  private record Pair(ASTNode pattern, ASTNode candidate) {}
  private record Query(KtExpression expression, Map<ASTNode, String> holes) {
    static Query parse(KtPsiFactory factory, String text) {
      var rewritten = new StringBuilder(text);
      var originalHoles = new HashMap<Integer, String>();
      var lexer = new KotlinLexer();
      var hole = HOLE.matcher(text);
      lexer.start(text);
      while (lexer.getTokenType() != null) {
        int start = lexer.getTokenStart();
        if (lexer.getTokenType() == KtTokens.FIELD_IDENTIFIER
            && hole.region(start, text.length()).lookingAt() && lexer.getTokenEnd() == hole.end() - 1) {
          // Quoting the same span preserves offsets used to distinguish holes from literal names.
          originalHoles.put(start, hole.group(1));
          rewritten.setCharAt(start, '\u0060');
          rewritten.setCharAt(hole.end() - 1, '\u0060');
        }
        lexer.advance();
      }

      var fragment = factory.createExpressionCodeFragment(rewritten.toString(), null);
      var expression = fragment.getContentElement();
      if (!isSearchableExpression(expression) || PsiTreeUtil.hasErrorElements(fragment)) return null;

      var holes = new HashMap<ASTNode, String>();
      PsiTreeUtil.processElements(expression, element -> {
        if (element instanceof KtNameReferenceExpression reference) {
          String name = originalHoles.get(reference.getTextRange().getStartOffset());
          if (name != null && isSearchableExpression(reference)) holes.put(reference.getNode(), name);
        }
        return true;
      });
      return holes.size() == originalHoles.size() ? new Query(expression, holes) : null;
    }
  }

  private static String readText(DataInputStream input, int length, int limit) throws IOException {
    if (length < 0 || length > limit) throw new IOException("Invalid input length");
    var bytes = new byte[length];
    input.readFully(bytes);
    return new String(bytes, StandardCharsets.UTF_8);
  }

  public static void main(String[] args) throws IOException {
    var input = new DataInputStream(System.in);
    int sourceLength = input.readInt();
    int queryLength = input.readInt();
    var source = Source.normalize(readText(input, sourceLength, ${KOTLIN_PATTERN_MAX_SOURCE_BYTES}));
    var queryText = readText(input, queryLength, ${KOTLIN_PATTERN_MAX_QUERY_BYTES})
        .replace("\r\n", "\n").replace('\r', '\n');
    var disposable = Disposer.newDisposable();
    try {
      var environment = KotlinCoreEnvironment.createForProduction(
          disposable, CompilerConfigurationCreationKt.create(CompilerConfiguration.Companion),
          EnvironmentConfigFiles.JVM_CONFIG_FILES);
      var factory = new KtPsiFactory(environment.getProject(), false);
      var query = Query.parse(factory, queryText);
      if (query == null) {
        System.out.println("querySyntax");
        return;
      }
      var file = factory.createFile("Buffer.kt", source.text());
      if (PsiTreeUtil.hasErrorElements(file)) {
        System.out.println("sourceSyntax");
        return;
      }
      var matches = findMatches(file.getNode(), query, source.originalOffsets());
      boolean limited = matches.size() > MAX_MATCHES;
      System.out.println(limited ? "limited" : "matches");
      matches.stream().limit(MAX_MATCHES).forEach(span -> System.out.println(span.start() + "\t" + span.end()));
    } finally {
      Disposer.dispose(disposable);
    }
  }

  private static boolean isSearchableExpression(PsiElement element) {
    // Kotlin PSI uses KtExpression for some statements and names that cannot be expression values.
    if (!(element instanceof KtExpression) || element instanceof KtBlockExpression
        || element instanceof KtLoopExpression || element instanceof KtConstructorCalleeExpression
        || element instanceof KtOperationReferenceExpression || element instanceof KtLabelReferenceExpression) return false;
    if (element instanceof KtDeclaration
        && !(element instanceof KtNamedFunction function && function.getName() == null)) return false;
    if (element instanceof KtBinaryExpression binary && KtTokens.ALL_ASSIGNMENTS.contains(binary.getOperationToken())) return false;
    var parent = element.getParent();
    if (parent instanceof KtQualifiedExpression qualified && qualified.getSelectorExpression() == element) return false;
    if (parent instanceof KtCallableReferenceExpression reference && reference.getCallableReference() == element) return false;
    return !(parent instanceof KtUserType || parent instanceof KtValueArgumentName
        || parent instanceof KtLabelReferenceExpression);
  }

  private static boolean isCallName(PsiElement element) {
    return element instanceof KtNameReferenceExpression && element.getParent() instanceof KtCallExpression call
        && call.getCalleeExpression() == element;
  }

  private static ArrayList<Span> findMatches(ASTNode root, Query query, int[] originalOffsets) {
    var matches = new ArrayList<Span>();
    var nodes = new ArrayDeque<ASTNode>();
    nodes.push(root);
    while (!nodes.isEmpty()) {
      var node = nodes.pop();
      var element = node.getPsi();
      if (element instanceof KtImportList || element instanceof KtPackageDirective) continue;
      if (isSearchableExpression(element) && !isCallName(element)
          && matches(query.expression().getNode(), node, query.holes())) {
        int start = originalOffsets[node.getStartOffset()];
        int end = originalOffsets[node.getStartOffset() + node.getTextLength()];
        var span = new Span(start, end);
        if (start < end && (matches.isEmpty() || !matches.get(matches.size() - 1).equals(span))) {
          matches.add(span);
          if (matches.size() > MAX_MATCHES) break;
        }
      }
      for (var child = node.getLastChildNode(); child != null; child = child.getTreePrev()) nodes.push(child);
    }
    return matches;
  }

  private static ASTNode significant(ASTNode node) {
    while (node != null && (node.getElementType() == TokenType.WHITE_SPACE || node.getPsi() instanceof PsiComment)) {
      node = node.getTreeNext();
    }
    return node;
  }

  private static boolean matches(ASTNode pattern, ASTNode candidate, Map<ASTNode, String> holes) {
    var pending = new ArrayDeque<Pair>();
    var bindings = new HashMap<String, ASTNode>();
    pending.push(new Pair(pattern, candidate));
    while (!pending.isEmpty()) {
      var pair = pending.pop();
      var left = pair.pattern();
      var right = pair.candidate();
      String name = holes.get(left);
      if (name != null) {
        if (!isSearchableExpression(right.getPsi())) return false;
        var previous = bindings.putIfAbsent(name, right);
        if (previous != null && !matches(previous, right, Map.of())) return false;
        continue;
      }
      if (left.getElementType() != right.getElementType()) return false;
      if (left.getFirstChildNode() == null) {
        if (!left.getText().equals(right.getText())) return false;
        continue;
      }
      var leftChild = significant(left.getFirstChildNode());
      var rightChild = significant(right.getFirstChildNode());
      while (leftChild != null && rightChild != null) {
        pending.push(new Pair(leftChild, rightChild));
        leftChild = significant(leftChild.getTreeNext());
        rightChild = significant(rightChild.getTreeNext());
      }
      if (leftChild != null || rightChild != null) return false;
    }
    return true;
  }
}
`;
