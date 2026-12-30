const stereotype = "org.springframework.stereotype.";
const injection = "org.springframework.beans.factory.annotation.";
const context = "org.springframework.context.annotation.";
const transaction = "org.springframework.transaction.annotation.";
const methodSecurity = "org.springframework.security.access.prepost.";
const web = "org.springframework.web.bind.annotation.";

// javac の名前解決と注釈定数の評価に使う。実プロジェクトのクラスパスやアノテーションプロセッサーは読み込まない。
const annotations = {
  COMPONENT: [stereotype + "Component", "TYPE", 'String value() default "";'],
  SERVICE: [stereotype + "Service", "TYPE", 'String value() default "";'],
  REPOSITORY: [stereotype + "Repository", "TYPE", 'String value() default "";'],
  CONTROLLER: [stereotype + "Controller", "TYPE", 'String value() default "";'],
  REST_CONTROLLER: [
    web + "RestController",
    "TYPE",
    'String value() default "";',
  ],
  CONFIGURATION: [
    context + "Configuration",
    "TYPE",
    'String value() default ""; boolean proxyBeanMethods() default true; boolean enforceUniqueMethods() default true;',
  ],
  BEAN: [
    context + "Bean",
    "METHOD,ANNOTATION_TYPE",
    'String[] value() default {}; String[] name() default {}; boolean autowireCandidate() default true; boolean defaultCandidate() default true; String initMethod() default ""; String destroyMethod() default "(inferred)"; Bootstrap bootstrap() default Bootstrap.DEFAULT; enum Bootstrap {DEFAULT,BACKGROUND}',
  ],
  AUTOWIRED: [
    injection + "Autowired",
    "FIELD,METHOD,CONSTRUCTOR,PARAMETER,ANNOTATION_TYPE",
    "boolean required() default true;",
  ],
  QUALIFIER: [
    injection + "Qualifier",
    "FIELD,METHOD,PARAMETER,TYPE,ANNOTATION_TYPE",
    'String value() default "";',
  ],
  VALUE: [
    injection + "Value",
    "FIELD,METHOD,PARAMETER,ANNOTATION_TYPE",
    "String value();",
  ],
  LAZY: [
    context + "Lazy",
    "TYPE,METHOD,CONSTRUCTOR,PARAMETER,FIELD",
    "boolean value() default true;",
  ],
  TRANSACTIONAL: [
    transaction + "Transactional",
    "TYPE,METHOD",
    [
      'String value() default "";',
      'String transactionManager() default "";',
      "String[] label() default {};",
      "Propagation propagation() default Propagation.REQUIRED;",
      "Isolation isolation() default Isolation.DEFAULT;",
      "int timeout() default -1;",
      'String timeoutString() default "";',
      "boolean readOnly() default false;",
      "Class<? extends Throwable>[] rollbackFor() default {};",
      "String[] rollbackForClassName() default {};",
      "Class<? extends Throwable>[] noRollbackFor() default {};",
      "String[] noRollbackForClassName() default {};",
    ].join(" "),
  ],
  PRE_AUTHORIZE: [
    methodSecurity + "PreAuthorize",
    "TYPE,METHOD",
    "String value();",
  ],
  POST_AUTHORIZE: [
    methodSecurity + "PostAuthorize",
    "TYPE,METHOD",
    "String value();",
  ],
  PRIMARY: [context + "Primary", "TYPE,METHOD", ""],
  FALLBACK: [context + "Fallback", "TYPE,METHOD", ""],
  PROFILE: [context + "Profile", "TYPE,METHOD", "String[] value();"],
  CONDITIONAL: [context + "Conditional", "TYPE,METHOD", "Class<?>[] value();"],
} as const;

export const springAnnotationNames = Object.entries(annotations)
  .map(
    ([constant, [qualifiedName]]) =>
      `static final String ${constant} = "${qualifiedName}";`,
  )
  .join("\n  ");

const transactionEnums = {
  Propagation: [
    "REQUIRED",
    "SUPPORTS",
    "MANDATORY",
    "REQUIRES_NEW",
    "NOT_SUPPORTED",
    "NEVER",
    "NESTED",
  ],
  Isolation: [
    "DEFAULT",
    "READ_UNCOMMITTED",
    "READ_COMMITTED",
    "REPEATABLE_READ",
    "SERIALIZABLE",
  ],
} as const;

export const springAnalysisSources = [
  ...Object.entries(annotations).map(
    ([constant, [qualifiedName, targets, members]]) => {
      const target = targets
        .split(",")
        .map((element) => `ElementType.${element}`)
        .join(",");
      const name = qualifiedName.slice(qualifiedName.lastIndexOf(".") + 1);
      const declaration = `@Target({${target}}) public @interface ${name} {${members}}`;
      return `Map.entry(${constant}, ${JSON.stringify(declaration)})`;
    },
  ),
  ...Object.entries(transactionEnums).map(([name, members]) => {
    const declaration = `public enum ${name} {${members.join(", ")}}`;
    return `Map.entry("${transaction}${name}", ${JSON.stringify(declaration)})`;
  }),
].join(",\n      ");
