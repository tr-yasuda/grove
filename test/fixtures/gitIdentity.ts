export const testGitIdentity = [
  "-c",
  "user.name=Test",
  "-c",
  "user.email=test@example.org",
  "-c",
  "commit.gpgSign=false",
] as const;
