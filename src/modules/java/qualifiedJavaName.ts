const javaIdentifier = String.raw`[$_\p{ID_Start}\p{Sc}\p{Pc}][$\p{ID_Continue}\p{Sc}\p{Pc}]*`;
export const qualifiedJavaName = new RegExp(
  `^${javaIdentifier}(?:\\.${javaIdentifier})*$`,
  "u",
);
