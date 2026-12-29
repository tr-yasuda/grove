export const KOTLIN_PSI_MAX_SOURCE_BYTES = 1024 * 1024;

export const kotlinPsiSource = String.raw`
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

  private static String readText(DataInputStream input, int length, int limit) throws IOException {
    if (length < 0 || length > limit) throw new IOException("Invalid input length");
    var bytes = new byte[length];
    input.readFully(bytes);
    return new String(bytes, StandardCharsets.UTF_8);
  }

  private static void withKotlinPsi(java.util.function.Consumer<KtPsiFactory> inspect) {
    var disposable = Disposer.newDisposable();
    try {
      var environment = KotlinCoreEnvironment.createForProduction(
          disposable, CompilerConfigurationCreationKt.create(CompilerConfiguration.Companion),
          EnvironmentConfigFiles.JVM_CONFIG_FILES);
      inspect.accept(new KtPsiFactory(environment.getProject(), false));
    } finally {
      Disposer.dispose(disposable);
    }
  }
`;
