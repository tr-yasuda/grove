type Finding = {
  file: string;
  error: {
    code: string;
    reason: string;
    line: number;
    character: number;
    scope: string;
  };
};

module.exports = {
  reporter(findings: Finding[], checked: { file: string }[]) {
    process.stdout.write(
      JSON.stringify({
        files: checked.map(({ file }) => file),
        issues: findings.map(
          ({ file, error: { code, reason, line, character, scope } }) => ({
            file,
            code,
            reason,
            line,
            character,
            scope,
          }),
        ),
      }),
    );
  },
};
