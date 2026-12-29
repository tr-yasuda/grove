type Finding = {
  file: string;
  error: {
    code: string;
    reason: string;
    line?: number;
    character?: number;
    scope: unknown;
    evidence?: string;
  };
};

type CheckedFile = {
  file: string;
  options?: { scope?: unknown };
};

module.exports = {
  reporter(findings: Finding[], checked: CheckedFile[]) {
    // JSHint 2.13.6 leaves the last evaluated string's scope in data.options.
    // Fatal errors omit evidence and always report "(main)", even for those strings.
    const evaluatedString = checked.some(({ options }) =>
      Boolean(options?.scope),
    );
    process.stdout.write(
      JSON.stringify({
        files: checked.map(({ file }) => file),
        issues: findings.map(({ file, error }) => ({
          file,
          code: error.code,
          reason: error.reason,
          ...(error.scope === "(main)" &&
          (!evaluatedString || error.evidence !== undefined)
            ? { line: error.line, character: error.character }
            : {}),
        })),
      }),
    );
  },
};
