import type { FolderApi } from "../modules/folderComparison/contract.ts";
import { modulePathSchema } from "../modules/build/moduleTarget.ts";
import { localWorkItemOperation } from "../modules/localWorkItems/contracts.ts";
import { jspJavaDirectory } from "../modules/java/webappLayout.ts";
import { MAX_WEB_XML_BYTES } from "../modules/java/servlet/descriptor.ts";
import {
  servletDescriptorPath,
  servletJavaDirectory,
} from "../modules/java/servlet/path.ts";
import { mainJavaRoot } from "../modules/java/jpaSources.ts";
import { MAX_STAGED_COMMIT_MESSAGE_BYTES } from "../modules/git/stagedCommit.ts";
import { MAX_FACELETS_SOURCE_BYTES } from "../modules/java/facelets/document.ts";
import {
  kubernetesLogSelection,
  kubernetesTarget,
} from "../modules/kubernetes/contracts.ts";
import { isAbsolute } from "node:path";
import { javaBinaryRequest } from "../modules/java/binaryContract.ts";
import type { SpringProjectChoice } from "../modules/springInitializr/requests.ts";
import { springProjectRequest } from "../modules/springInitializr/request.ts";
import { MAX_LOMBOK_SOURCE_BYTES } from "../modules/java/lombokSources.ts";
import { WEBPACK_SOURCE_MAX_BYTES } from "../modules/webpack/contracts.ts";
import { DEPENDENCY_SOURCE_MAX_BYTES } from "../modules/editor/dependencyTypeContract.ts";
import { SYMBOL_SOURCE_LIMIT } from "../modules/editor/symbolSourceFiles.ts";
import { MAX_HTML_REGISTRATION_SOURCE_BYTES } from "../modules/editor/htmlRegistrationContract.ts";
import { SYMBOL_CONFIG_PROBE_LIMIT } from "../modules/editor/symbolConfigFiles.ts";
import { PRETTIER_INPUT_MAX_BYTES } from "../modules/editor/prettierProcess.ts";
import { composeConfigSelection } from "../modules/compose/configContract.ts";
import { composeLogTarget } from "../modules/compose/docker.ts";
import { LINT_INPUT_MAX_BYTES } from "../modules/editor/lintProcess.ts";
import {
  fxmlControllerName,
  MAX_FXML_SOURCE_BYTES,
} from "../modules/java/fxml/document.ts";
import { gradleDebugQuery } from "../modules/java/gradleDebugContract.ts";
import {
  javaMove,
  javaRunOptions,
  javaValueReference,
  javaValueOffset,
  javaValueView,
} from "../modules/java/runContract.ts";
import {
  nodeDebugMove,
  nodeRunOptions,
  scriptRunOptions,
} from "../modules/nodeRun/contract.ts";
import { javaValueFlowQuery } from "../modules/java/javaValueFlowContract.ts";
import { javaCodePatternQuery } from "../modules/java/javaCodePatternContract.ts";
import { MAX_JAVA_BUNDLE_SOURCE_BYTES } from "../modules/java/javaBundleReferenceParser.ts";
import { JAVA_STRUCTURE_INPUT_MAX_BYTES } from "../modules/java/javaStructureParser.ts";
import { javaInspection, javaSourceName } from "../modules/java/java.ts";
import {
  jpaSourceName,
  MAX_JPA_SOURCE_BYTES,
} from "../modules/java/jpaDeclarations.ts";
import { MAX_CDI_SOURCE_BYTES } from "../modules/java/cdi/navigation.ts";
import { MAX_JAVA_HTTP_SOURCE_BYTES } from "../modules/java/javaHttpSyntax.ts";
import { MAX_KAFKA_SOURCE_BYTES } from "../modules/java/springKafkaTopics.ts";
import { KOTLIN_INPUT_MAX_BYTES } from "../modules/kotlin/compiler.ts";
import { KOTLIN_PATTERN_MAX_QUERY_BYTES } from "../modules/kotlin/codePatternContract.ts";
import { KOTLIN_PSI_MAX_SOURCE_BYTES } from "../modules/kotlin/psiSource.ts";
import {
  searchTextCursor,
  searchTextQuery,
} from "../modules/workspace/searchText.ts";
import { todoSearchFilters } from "../modules/workspace/searchTodos.ts";
import { javaExternalizationRequest } from "../modules/workspace/javaExternalizationPlan.ts";
import { symbolRenameRequest } from "../modules/workspace/symbolRenamePlan.ts";
import { textReplacementRequest } from "../modules/workspace/replacementPlan.ts";
import { planOperation } from "../modules/planning/plan.ts";
import { candidateCount } from "../modules/candidates/api.ts";
import { actionSchema } from "../modules/github/actions.ts";
import { linkSchema, repository } from "../modules/github/links.ts";
import {
  gitLabDraftSelection,
  gitLabMrNumber,
  gitLabProject,
} from "../modules/gitlab/project.ts";
import { providerSchema } from "../modules/sessions/session.ts";
import { invariantName } from "../modules/build/quint.ts";
import { comparisonPngPath } from "../modules/build/comparisonScreenshot.ts";
import { taskKeySchema } from "../modules/build/jobs.ts";
import { gradleDependencyQuerySchema } from "../modules/build/gradleDependencies.ts";
import { gradleTaskQuerySchema } from "../modules/build/gradleTask.ts";
import { MAX_HTTP_FILE_BYTES } from "../modules/http/request.ts";
import { MAX_IMPACT_SOURCE_BYTES } from "../modules/impact/api.ts";
import {
  httpMockResponseSchema,
  httpMockRouteSchema,
} from "../modules/http/mockDefinition.ts";
import {
  languageServerCallHierarchyQuery,
  languageServerConfiguration,
  languageServerFeature,
  languageServerPosition,
  languageServerSnapshot,
} from "../modules/lsp/contracts.ts";
import { z } from "zod";
import type { TextMateBundleSource } from "../modules/textMate/bundle.ts";
import type { DesktopOpenTarget } from "./desktopOpen.ts";
import type { VitePreviewApi } from "../modules/vitePreview/contract.ts";
import type { Api } from "../service.ts";
import type { Shells } from "../modules/terminal/shell.ts";
import { validateGitRevisionChoice } from "../modules/git/revisionComparison.ts";
import { revision, validatePath } from "../modules/git/validation.ts";
import { helmReviewRequest } from "../modules/helm/contract.ts";
import { flywaySqlRequest } from "../modules/flyway/names.ts";
import { flywayReviewRequest } from "../modules/flyway/reviewContract.ts";
import { liquibaseRequest } from "../modules/liquibase/contract.ts";
import {
  springModulithComparison,
  springModulithSelection,
} from "../modules/modulith/contract.ts";
import { kustomizeRequest } from "../modules/kustomize/contract.ts";
import { worktreeTextEncoding } from "../modules/workspace/textEncoding.ts";
import { commentSchema } from "../modules/review/comment.ts";

type DesktopHandlers = Api &
  Partial<FolderApi> & {
    takeDesktopOpen?: () => Promise<DesktopOpenTarget | undefined>;
    discardDesktopOpen?: () => void;
    flushDraftStorage: () => void;
    reloadRenderer: () => Promise<void>;
    setDialogLanguage: (locale: "ja" | "en") => void;
    pluginCatalog: (location: string) => Promise<string>;
    choose: () => Promise<string | undefined>;
    renderMarkdownPdf?: (html: string) => Promise<Uint8Array>;
    chooseTextMateBundle?: () => Promise<TextMateBundleSource | undefined>;
    chooseSpringProjectParent?: () => Promise<SpringProjectChoice | undefined>;
    terminal: Shells["attach"];
    input: Shells["input"];
    terminalDrained: Shells["acknowledge"];
  };

type DesktopOperations = DesktopHandlers & VitePreviewApi;

// Allow HTML markup around the 524,288-unit Markdown input while bounding IPC copies.
const maxPrintDocumentLength = 4 * 1024 * 1024;
const sessionId = z.string().min(1);
const fileVersion = z.string().regex(/^[a-f0-9]{64}$/);
const referenceId = z.string().min(1);
const cursor = z.int().nonnegative().optional();
const checkoutPath = z.string().transform((path) => {
  validatePath(path);
  return path;
});
const dependencyField = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^:\s\p{Cc}]+$/u);
const htmlRegistrationQuery = z
  .strictObject({
    path: checkoutPath,
    version: fileVersion,
    source: z.string().max(MAX_HTML_REGISTRATION_SOURCE_BYTES),
    cursor: z.int().min(0).max(MAX_HTML_REGISTRATION_SOURCE_BYTES),
  })
  .refine(({ path }) => /\.html?$/i.test(path));
const gitRevision = z.string().transform(revision);
const gitRevisionChoice = z.string().transform(validateGitRevisionChoice);
const historyCode = z.strictObject({
  mode: z.enum(["lines", "count"]),
  text: z
    .string()
    .min(1)
    .max(256)
    .refine(
      (value) => !/[\r\n\p{Surrogate}]/u.test(value) && !value.includes("\0"),
    ),
});
const historyCursor = z
  .strictObject({
    position: z.int().positive(),
    boundary: gitRevision,
    prefix: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .nullable();
const commitHistoryDate = z.union([z.iso.date(), z.literal("")]);
const sessionRequest = z.tuple([sessionId]);
const symbolConfigVersions = z
  .array(
    z.object({ path: checkoutPath, version: fileVersion.nullable() }).strict(),
  )
  .max(SYMBOL_CONFIG_PROBE_LIMIT);
const symbolSourceVersions = z
  .array(z.object({ path: checkoutPath, version: fileVersion }).strict())
  .max(SYMBOL_SOURCE_LIMIT);
const symbolMissingSources = z.array(checkoutPath).max(SYMBOL_SOURCE_LIMIT);
const fileRequest = z.tuple([sessionId, checkoutPath]);
const reviewComment = commentSchema
  .extend({
    path: checkoutPath,
    oldPath: checkoutPath,
    base: gitRevision,
    target: gitRevision,
  })
  .strict()
  .refine(
    (note) =>
      note.start > 0 && note.end >= note.start && note.text.trim().length > 0,
  );

const javaSourcePositionRequest = z
  .tuple([
    sessionId,
    checkoutPath.refine((path) => path.endsWith(".java")),
    z.uuid(),
    z.string().max(MAX_JPA_SOURCE_BYTES),
    z.int().nonnegative().max(MAX_JPA_SOURCE_BYTES),
  ])
  .refine(([, , , source, offset]) => offset <= source.length);

const javaHttpSourceRequest = z.tuple([
  z.uuid(),
  z.string().max(MAX_JAVA_HTTP_SOURCE_BYTES),
  javaSourceName,
]);

// Every operation, including methods with no arguments, needs an exact
// envelope. Authorization, ownership and size limits remain in the handlers.
const requestSchemas = {
  list: z.tuple([]),
  composeConfig: z.tuple([sessionId, z.uuid(), composeConfigSelection]),
  kubernetesCancel: z.tuple([sessionId, z.uuid()]),
  kubernetesPodStatus: z.tuple([sessionId, z.uuid(), kubernetesTarget]),
  kubernetesPodLogs: z.tuple([
    sessionId,
    z.uuid(),
    kubernetesTarget,
    kubernetesLogSelection,
  ]),
  composeStatus: z.tuple([sessionId, z.uuid()]),
  composeCancel: z.tuple([sessionId, z.uuid()]),
  composeLogs: z.tuple([sessionId, z.uuid(), composeLogTarget]),
  httpPreview: z.tuple([
    sessionId,
    checkoutPath,
    z.uuid(),
    z.string().max(MAX_HTTP_FILE_BYTES),
    z.int().positive(),
  ]),
  httpMockStart: z.tuple([sessionId, httpMockRouteSchema]),
  httpMockUpdate: z.tuple([sessionId, z.uuid(), httpMockResponseSchema]),
  httpMockStatus: sessionRequest,
  httpMockStop: z.tuple([sessionId, z.uuid()]),
  httpSend: z.tuple([
    sessionId,
    checkoutPath,
    z.uuid(),
    z.literal("mock").optional(),
  ]),
  httpCancel: z.tuple([sessionId, checkoutPath, z.uuid()]),
  gitlabProjects: sessionRequest,
  gitlabReview: z.tuple([sessionId, gitLabProject, gitLabMrNumber]),
  gitlabDraft: z.tuple([
    sessionId,
    gitLabProject,
    gitLabMrNumber,
    gitLabDraftSelection,
    z.enum(["ja", "en"]),
  ]),
  githubLocal: sessionRequest,
  githubOverview: z.tuple([repository]),
  githubPull: z.tuple([repository, z.int().positive(), sessionId.optional()]),
  githubPullTarget: z.tuple([repository, z.int().positive()]),
  githubIssue: z.tuple([repository, z.int().positive()]),
  githubLogs: z.tuple([repository, z.int().positive(), z.int().positive()]),
  githubBranch: z.tuple([repository, z.string().min(1)]),
  githubViewer: z.tuple([]),
  githubExecute: z
    .tuple([
      sessionId,
      repository,
      actionSchema,
      z.int().positive().optional(),
      z.uuid().optional(),
    ])
    .refine(
      ([, , action, viewer]) =>
        ["push", "pushToPull"].includes(action.kind) === (viewer === undefined),
    ),
  githubAcknowledge: z.tuple([sessionId, referenceId, z.boolean().optional()]),
  githubCreate: z
    .tuple([
      sessionId,
      repository,
      z.enum(["pull", "issue"]),
      z.int().positive(),
      z
        .string()
        .regex(/^[a-f0-9]{40}$/)
        .optional(),
    ])
    .refine(([, , kind, , sha]) => (kind === "pull") === !!sha),
  githubLink: z.tuple([sessionId, linkSchema.nullable()]),
  flushDraftStorage: z.tuple([]),
  reloadRenderer: z.tuple([]),
  setDialogLanguage: z.tuple([z.enum(["ja", "en"])]),
  pluginCatalog: z.tuple([z.url({ protocol: /^https$/ })]),
  choose: z.tuple([]),
  renderMarkdownPdf: z.tuple([z.string().min(1).max(maxPrintDocumentLength)]),
  chooseComparisonFolders: z.tuple([z.uuid()]),
  refreshComparisonFolders: z.tuple([
    z.uuid(),
    z.enum(["bytes", "text", "size", "modified"]),
  ]),
  readFolderDifference: z.tuple([z.uuid(), z.uuid(), z.int().nonnegative()]),
  closeFolderComparison: z.tuple([z.uuid()]),
  chooseTextMateBundle: z.tuple([]),
  chooseSpringProjectParent: z.tuple([]),
  springProjectStatus: z.tuple([]),
  dismissSpringProjectResult: z.tuple([]),
  springInitializrOptions: z.tuple([]),
  createSpringProject: z.tuple([springProjectRequest]),
  pendingSessions: z.tuple([]),
  recoverSession: sessionRequest,
  forgetPendingSession: sessionRequest,
  impact: z.tuple([sessionId, gitRevision, gitRevision]),
  impactSource: z.tuple([
    sessionId,
    gitRevision,
    checkoutPath,
    z
      .int()
      .min(1)
      .max(MAX_IMPACT_SOURCE_BYTES + 1),
    z.string().regex(/^[a-f0-9]{64}$/),
  ]),
  compareJobs: z.tuple([
    sessionId,
    gitRevision,
    gitRevision,
    taskKeySchema,
    comparisonPngPath.optional(),
  ]),
  jobComparisonScreenshots: z.tuple([sessionId, z.uuid()]),
  removeJobComparisonScreenshots: z.tuple([sessionId, z.uuid()]),
  jobComparisons: sessionRequest,
  forkSession: z.tuple([sessionId, gitRevision, z.string()]),
  forkHistory: z.tuple([sessionId, cursor]),
  create: z.tuple([z.string().min(1), z.string(), providerSchema.optional()]),
  initialDraftStored: sessionRequest,
  detail: z.tuple([sessionId, cursor]),
  usageHistory: z.tuple([sessionId, cursor]),
  history: z.tuple([cursor]),
  rename: z.tuple([sessionId, z.string()]),
  archive: z.tuple([sessionId, z.boolean()]),
  run: z.tuple([
    sessionId,
    z.string(),
    z.array(referenceId).optional(),
    referenceId.optional(),
    z.array(referenceId).optional(),
  ]),
  submitPrompt: z.tuple([sessionId, z.string(), z.uuid()]),
  promptAccepted: z.tuple([sessionId, z.uuid()]),
  interrupt: sessionRequest,
  retryOutcome: sessionRequest,
  answer: z.tuple([sessionId, referenceId, z.string()]),
  note: z.tuple([sessionId, reviewComment]),
  reanchor: z.tuple([
    sessionId,
    referenceId,
    gitRevision,
    gitRevision,
    z.int().positive(),
  ]),
  discard: z.tuple([sessionId, referenceId]),
  diagnose: z.union([
    z.tuple([z.string()]),
    z.tuple([z.string(), javaInspection]),
  ]),
  readSpringConfiguration: fileRequest,
  checkKotlin: z.tuple([
    sessionId,
    checkoutPath,
    z.uuid(),
    z.string().max(KOTLIN_INPUT_MAX_BYTES),
  ]),
  cancelKotlinCheck: z.tuple([sessionId, z.uuid()]),
  checkShell: z.tuple([
    sessionId,
    checkoutPath,
    z.uuid(),
    z.string().max(LINT_INPUT_MAX_BYTES),
  ]),
  cancelShellCheck: z.tuple([sessionId, z.uuid()]),
  searchKotlinCodePattern: z.tuple([
    sessionId,
    z.uuid(),
    z.string().max(KOTLIN_PSI_MAX_SOURCE_BYTES),
    z.string().max(KOTLIN_PATTERN_MAX_QUERY_BYTES),
  ]),
  cancelKotlinCodePattern: z.tuple([z.uuid()]),
  inspectKtorRoutes: z.tuple([
    sessionId,
    z.uuid(),
    z.string().max(KOTLIN_PSI_MAX_SOURCE_BYTES),
  ]),
  cancelKtorRoutes: z.tuple([z.uuid()]),
  prepareVitePreview: sessionRequest,
  cancelVitePreviewApproval: z.tuple([sessionId, z.uuid()]),
  startVitePreview: z.tuple([sessionId, z.uuid()]),
  vitePreviewStatus: sessionRequest,
  readVitePreviewException: z.tuple([sessionId, z.uuid(), z.int().positive()]),
  reloadVitePreview: z.tuple([sessionId, z.uuid()]),
  stopVitePreview: z.tuple([sessionId, z.uuid()]),
  analyzeJfr: z.tuple([sessionId, checkoutPath, z.uuid()]),
  chooseJfr: z.tuple([sessionId, z.uuid()]),
  cancelJfrAnalysis: z.tuple([sessionId, z.uuid()]),
  prepareNodeRun: z.tuple([sessionId, checkoutPath, nodeRunOptions]),
  prepareShellRun: z.tuple([sessionId, checkoutPath, scriptRunOptions]),
  prepareGroovyRun: z.tuple([sessionId, checkoutPath, scriptRunOptions]),
  cancelNodeRunPreview: z.tuple([sessionId, z.uuid()]),
  startNodeRun: z.tuple([sessionId, z.uuid()]),
  runningPrograms: z.tuple([]),
  isRunningProgram: z.tuple([sessionId, z.uuid()]),
  nodeRunState: sessionRequest,
  moveNodeRun: z.tuple([sessionId, z.uuid(), z.uuid(), nodeDebugMove]),
  inspectNodeFrame: z.tuple([
    sessionId,
    z.uuid(),
    z.uuid(),
    z.int().nonnegative(),
  ]),
  inspectNodeValue: z.tuple([
    sessionId,
    z.uuid(),
    z.uuid(),
    z.int().nonnegative(),
    z.uuid(),
  ]),
  stopNodeRun: z.tuple([sessionId, z.uuid()]),
  languageServerPrepare: z.tuple([sessionId, languageServerConfiguration]),
  languageServerCancelPrepare: z.tuple([sessionId, z.uuid()]),
  languageServerStart: z.tuple([sessionId, z.uuid()]),
  languageServerStatus: sessionRequest,
  languageServerStop: z.tuple([sessionId, z.uuid()]),
  languageServerSync: z.tuple([sessionId, z.uuid(), languageServerSnapshot]),
  languageServerSaved: z.tuple([sessionId, z.uuid(), languageServerSnapshot]),
  languageServerClose: z.tuple([sessionId, z.uuid(), z.int().positive()]),
  languageServerDiagnostics: z.tuple([
    sessionId,
    z.uuid(),
    z.int().positive(),
    z.int().positive(),
    z.int().nonnegative(),
  ]),
  languageServerPrepareJavaBuild: z.tuple([
    sessionId,
    z.uuid(),
    languageServerSnapshot,
  ]),
  languageServerStartJavaBuild: z.tuple([sessionId, z.uuid(), z.uuid()]),
  languageServerCancelJavaBuild: z.tuple([sessionId, z.uuid(), z.uuid()]),
  languageServerCancelQuery: z.tuple([sessionId, z.uuid(), z.uuid()]),
  languageServerQuery: z.tuple([
    sessionId,
    z.uuid(),
    languageServerSnapshot,
    languageServerFeature,
    languageServerPosition,
    z.uuid().optional(),
  ]),
  languageServerJavaSource: z.tuple([sessionId, z.uuid(), z.uuid(), z.uuid()]),
  languageServerCallHierarchy: z.tuple([
    sessionId,
    z.uuid(),
    languageServerSnapshot,
    languageServerCallHierarchyQuery,
    z.uuid(),
  ]),
  languageServerDocumentSymbols: z.tuple([
    sessionId,
    z.uuid(),
    languageServerSnapshot,
    z.uuid().optional(),
  ]),
  prepareEslint: z.tuple([
    sessionId,
    checkoutPath,
    z.enum(["check", "fix"]).optional(),
  ]),
  runEslint: z.tuple([
    sessionId,
    checkoutPath,
    z.uuid(),
    z.string().max(LINT_INPUT_MAX_BYTES),
    z.enum(["check", "fix"]).optional(),
  ]),
  cancelEslint: z.tuple([sessionId, z.uuid()]),
  prepareStylelint: fileRequest,
  runStylelint: z.tuple([
    sessionId,
    checkoutPath,
    z.uuid(),
    z.string().max(LINT_INPUT_MAX_BYTES),
  ]),
  cancelStylelint: z.tuple([sessionId, z.uuid()]),
  prepareJshint: fileRequest,
  runJshint: z.tuple([
    sessionId,
    checkoutPath,
    z.uuid(),
    z.string().max(LINT_INPUT_MAX_BYTES),
  ]),
  cancelJshint: z.tuple([sessionId, z.uuid()]),
  preparePrettier: fileRequest,
  runPrettier: z.tuple([
    sessionId,
    checkoutPath,
    z.uuid(),
    z.string().max(PRETTIER_INPUT_MAX_BYTES),
  ]),
  cancelPrettier: z.tuple([sessionId, z.uuid()]),
  prepareShfmt: fileRequest,
  runShfmt: z.tuple([
    sessionId,
    checkoutPath,
    z.uuid(),
    z.string().max(LINT_INPUT_MAX_BYTES),
  ]),
  cancelShfmt: z.tuple([sessionId, z.uuid()]),
  image: fileRequest,
  compareHelmChart: z.tuple([sessionId, z.uuid(), helmReviewRequest]),
  cancelHelmChartComparison: z.tuple([sessionId, z.uuid()]),
  sqliteSnapshot: fileRequest,
  sqliteSnapshotPair: z.tuple([sessionId, checkoutPath, checkoutPath]),
  bytecode: fileRequest,
  javaBinaryView: z.tuple([
    sessionId,
    checkoutPath,
    javaBinaryRequest,
    z.uuid(),
  ]),
  cancelJavaBinaryView: z.tuple([sessionId, z.uuid()]),
  lombokSource: z.tuple([
    sessionId,
    checkoutPath.refine(
      (path) =>
        path.endsWith(".java") &&
        !/(?:^|\/)(?:module|package)-info\.java$/.test(path),
    ),
    z.uuid(),
    z.string().max(MAX_LOMBOK_SOURCE_BYTES),
    fileVersion,
  ]),
  cancelLombokSource: z.tuple([z.uuid()]),
  javaFileStructure: z.tuple([
    z.uuid(),
    z.string().max(JAVA_STRUCTURE_INPUT_MAX_BYTES),
    javaSourceName,
  ]),
  javaValueFlow: z.tuple([z.uuid(), javaSourceName, javaValueFlowQuery]),
  cancelJavaValueFlow: z.tuple([z.uuid()]),
  javaCodePattern: z.tuple([z.uuid(), javaSourceName, javaCodePatternQuery]),
  cancelJavaCodePattern: z.tuple([z.uuid()]),
  cancelJavaFileStructure: z.tuple([z.uuid()]),
  springMvcEndpoints: javaHttpSourceRequest,
  cancelSpringMvcEndpoints: z.tuple([z.uuid()]),
  openFeignEndpoints: javaHttpSourceRequest,
  cancelOpenFeignEndpoints: z.tuple([z.uuid()]),
  jakartaRestEndpoints: javaHttpSourceRequest,
  cancelJakartaRestEndpoints: z.tuple([z.uuid()]),
  micronautHttpEndpoints: javaHttpSourceRequest,
  cancelMicronautHttpEndpoints: z.tuple([z.uuid()]),
  springKafkaTopics: z.tuple([
    sessionId,
    checkoutPath.refine((path) => path.endsWith(".java")),
    z.uuid(),
    z.string().max(MAX_KAFKA_SOURCE_BYTES),
  ]),
  javaHierarchy: javaSourcePositionRequest,
  javaMethodHierarchy: javaSourcePositionRequest,
  cancelJavaHierarchy: z.tuple([sessionId, z.uuid()]),
  cancelJavaMethodHierarchy: z.tuple([sessionId, z.uuid()]),
  springBeanCandidates: javaSourcePositionRequest,
  springPointcutDeclaration: javaSourcePositionRequest,
  cancelSpringPointcutDeclaration: z.tuple([sessionId, z.uuid()]),
  cancelSpringBeanCandidates: z.tuple([sessionId, z.uuid()]),
  searchCdiInjection: z.tuple([
    sessionId,
    checkoutPath.refine((path) => path.endsWith(".java")),
    z.uuid(),
    z.string().max(MAX_CDI_SOURCE_BYTES),
    z.int().nonnegative().max(MAX_CDI_SOURCE_BYTES),
  ]),
  cancelCdiInjection: z.tuple([sessionId, z.uuid()]),
  cancelSpringKafkaTopics: z.tuple([sessionId, z.uuid()]),
  jpaDeclarations: z.tuple([
    z.uuid(),
    z.string().max(MAX_JPA_SOURCE_BYTES),
    jpaSourceName,
  ]),
  searchJpaDeclarations: z.tuple([
    sessionId,
    z.uuid(),
    z.strictObject({
      path: checkoutPath,
      source: z.string().max(MAX_JPA_SOURCE_BYTES).optional(),
      directory: checkoutPath.optional(),
    }),
  ]),
  servletMappings: z.tuple([
    sessionId,
    checkoutPath.refine((path) => servletDescriptorPath.test(path)),
    z.uuid(),
    z.string().max(MAX_WEB_XML_BYTES),
    z.boolean(),
  ]),
  cancelServletMappings: z.tuple([sessionId, z.uuid()]),
  fxmlReferences: z.tuple([
    sessionId,
    checkoutPath.refine((path) => /\.fxml$/i.test(path)),
    z.uuid(),
    z.string().max(MAX_FXML_SOURCE_BYTES),
  ]),
  cancelFxmlReferences: z.tuple([sessionId, z.uuid()]),
  faceletsReferences: z.tuple([
    sessionId,
    checkoutPath.refine((path) => /\.xhtml$/i.test(path)),
    z.uuid(),
    z.string().max(MAX_FACELETS_SOURCE_BYTES),
  ]),
  cancelFaceletsReferences: z.tuple([sessionId, z.uuid()]),
  searchJpaRepositoryProperties: z.tuple([
    sessionId,
    z.uuid(),
    z.strictObject({
      path: z
        .string()
        .regex(/\.java$/i)
        .pipe(checkoutPath),
      source: z.string().max(MAX_JPA_SOURCE_BYTES),
      directory: checkoutPath.optional(),
    }),
  ]),
  searchHqlDeclarations: z.tuple([
    sessionId,
    z.uuid(),
    z.strictObject({
      path: checkoutPath.refine((path) => path.endsWith(".java")),
      source: z.string().max(MAX_JPA_SOURCE_BYTES),
    }),
  ]),
  searchJakartaFindFields: z.tuple([
    sessionId,
    z.uuid(),
    z.strictObject({
      path: checkoutPath.refine((path) => path.endsWith(".java")),
      source: z.string().max(MAX_JPA_SOURCE_BYTES),
    }),
  ]),
  cancelJpaInspection: z.tuple([z.uuid()]),
  findCustomElementRegistrations: z.tuple([
    sessionId,
    z.uuid(),
    htmlRegistrationQuery,
  ]),
  cancelCustomElementSearch: z.tuple([sessionId, z.uuid()]),
  findAngularJsControllers: z.tuple([
    sessionId,
    z.uuid(),
    htmlRegistrationQuery,
  ]),
  cancelAngularJsControllerSearch: z.tuple([sessionId, z.uuid()]),
  prepareJavaRun: z.tuple([sessionId, checkoutPath, javaRunOptions]),
  prepareGradleTestDebug: z.tuple([sessionId, gradleDebugQuery]),
  prepareQuarkusDev: sessionRequest,
  cancelQuarkusDev: z.tuple([sessionId, z.uuid()]),
  startQuarkusDev: z.tuple([sessionId, z.uuid()]),
  quarkusDevStatus: sessionRequest,
  stopQuarkusDev: z.tuple([sessionId, z.uuid()]),
  prepareTomcatWar: z.tuple([
    sessionId,
    checkoutPath,
    z
      .string()
      .max(4096)
      .refine((path) => !/[\0\uD800-\uDFFF]/u.test(path) && isAbsolute(path)),
  ]),
  cancelTomcatWar: z.tuple([sessionId, z.uuid()]),
  startTomcatWar: z.tuple([sessionId, z.uuid()]),
  tomcatWarStatus: sessionRequest,
  probeTomcatWar: z.tuple([sessionId, z.uuid()]),
  stopTomcatWar: z.tuple([sessionId, z.uuid()]),
  cancelJavaRunReview: z.tuple([sessionId, z.uuid()]),
  startJavaRun: z.tuple([sessionId, z.uuid()]),
  javaRunState: sessionRequest,
  inspectJavaRunValue: z.tuple([
    sessionId,
    z.uuid(),
    z.uuid(),
    javaValueReference,
    javaValueOffset,
    javaValueView.optional(),
  ]),
  moveJavaRun: z.tuple([sessionId, z.uuid(), z.uuid(), javaMove]),
  stopJavaRun: z.tuple([sessionId, z.uuid()]),
  indentation: fileRequest,
  read: z.tuple([sessionId, checkoutPath, z.int().positive().optional()]),
  readEditorText: fileRequest,
  readWithEncoding: z.tuple([sessionId, checkoutPath, worktreeTextEncoding]),
  dependencyType: z.tuple([
    sessionId,
    checkoutPath,
    z.strictObject({
      source: z.string().max(DEPENDENCY_SOURCE_MAX_BYTES),
      offset: z.int().nonnegative().max(DEPENDENCY_SOURCE_MAX_BYTES),
    }),
  ]),
  webpackImport: z.tuple([
    sessionId,
    checkoutPath,
    z.strictObject({
      source: z.string().max(WEBPACK_SOURCE_MAX_BYTES),
      offset: z.int().nonnegative().max(WEBPACK_SOURCE_MAX_BYTES),
      sourceVersion: fileVersion,
    }),
    z.uuid(),
  ]),
  cancelWebpackImport: z.tuple([sessionId, z.uuid()]),
  readSymbolConfig: fileRequest,
  readSymbolSource: fileRequest,
  verifySymbolProject: z.tuple([
    sessionId,
    symbolConfigVersions,
    symbolSourceVersions,
    symbolMissingSources,
  ]),
  verifySymbolConfigs: z.tuple([
    sessionId,
    symbolConfigVersions,
    symbolMissingSources.optional(),
  ]),
  searchText: z.tuple([
    sessionId,
    searchTextQuery,
    searchTextCursor.optional(),
    z.uuid().optional(),
  ]),
  searchTodos: z.tuple([
    sessionId,
    todoSearchFilters,
    searchTextCursor.optional(),
    z.uuid().optional(),
  ]),
  cancelTextSearch: z.tuple([sessionId, z.uuid()]),
  symbolRenameInventory: sessionRequest,
  previewJavaExternalization: z.tuple([
    sessionId,
    javaExternalizationRequest,
    z.uuid().optional(),
  ]),
  cancelJavaExternalizationPreview: z.tuple([sessionId, z.uuid()]),
  applyJavaExternalization: z.tuple([sessionId, z.uuid()]),
  previewSymbolRename: z.tuple([sessionId, symbolRenameRequest]),
  applySymbolRename: z.tuple([sessionId, z.uuid()]),
  previewTextReplacement: z.tuple([sessionId, textReplacementRequest]),
  applyTextReplacement: z.tuple([sessionId, z.uuid()]),
  textReplacementStatus: sessionRequest,
  cancelTextReplacementPreview: z.tuple([sessionId, z.uuid()]),
  readTextReplacementBackup: z.tuple([sessionId, z.uuid(), z.uuid()]),
  restoreTextReplacement: z.tuple([sessionId, z.uuid(), z.uuid()]),
  javaBundleReference: z.tuple([
    sessionId,
    z.strictObject({
      path: checkoutPath,
      version: fileVersion,
      line: z.int().positive(),
      column: z.int().positive(),
    }),
    z.uuid(),
  ]),
  cancelJavaBundleReference: z.tuple([sessionId, z.uuid()]),
  resourceBundle: z.tuple([
    sessionId,
    z.strictObject({
      path: checkoutPath,
      root: checkoutPath.optional(),
      reference: z
        .strictObject({
          key: z.string().max(MAX_JAVA_BUNDLE_SOURCE_BYTES),
          sourceFile: z.strictObject({
            path: checkoutPath,
            version: fileVersion,
          }),
        })
        .optional(),
      locale: z
        .string()
        .regex(/^[A-Za-z0-9_-]+$/)
        .optional(),
      review: z
        .strictObject({
          base: gitRevision,
          target: gitRevision,
          oldPath: checkoutPath.optional(),
        })
        .optional(),
    }),
  ]),
  jspInclude: z.tuple([
    sessionId,
    checkoutPath,
    fileVersion,
    z.int().positive(),
    z.int().positive(),
    z.uuid(),
  ]),
  jspBean: z.tuple([
    sessionId,
    checkoutPath,
    fileVersion,
    z.int().positive(),
    z.int().positive(),
    z.uuid(),
  ]),
  cancelJspInclude: z.tuple([sessionId, z.uuid()]),
  cancelJspBean: z.tuple([sessionId, z.uuid()]),
  thymeleafFragment: z.tuple([
    sessionId,
    checkoutPath,
    fileVersion,
    z.int().positive(),
    z.int().positive(),
    z.uuid(),
  ]),
  cancelThymeleafFragment: z.tuple([sessionId, z.uuid()]),
  angularRelatedFiles: z.tuple([
    sessionId,
    checkoutPath,
    fileVersion,
    z.uuid(),
  ]),
  cancelAngularRelatedFiles: z.tuple([sessionId, z.uuid()]),
  takeDesktopOpen: z.tuple([]),
  discardDesktopOpen: z.tuple([]),
  nextRoutes: z.tuple([sessionId, z.uuid().optional()]),
  cancelNextRoutes: z.tuple([sessionId, z.uuid()]),
  readWorktreeLocation: z.tuple([
    z
      .object({
        session: sessionId,
        path: checkoutPath,
        line: z.int().positive(),
        column: z.int().positive().optional(),
        version: fileVersion.optional(),
        sourceFile: z
          .object({ path: checkoutPath, version: fileVersion })
          .strict()
          .optional(),
        absentPath: checkoutPath.optional(),
        jspConfigVersion: fileVersion.nullable().optional(),
        fxmlScope: z
          .strictObject({
            controller: z
              .string()
              .max(MAX_FXML_SOURCE_BYTES)
              .regex(fxmlControllerName),
            version: fileVersion,
          })
          .optional(),
        javaSnapshot: z
          .strictObject({
            path: checkoutPath,
            directory: checkoutPath.optional(),
            version: fileVersion,
            purpose: z
              .enum([
                "kafkaTopics",
                "cdi",
                "springBeans",
                "springPointcuts",
                "jakartaFind",
                "hierarchy",
                "hql",
                "servlet",
                "jspBean",
                "facelets",
              ])
              .optional(),
          })
          .refine(({ path, purpose }) =>
            purpose === "servlet"
              ? !!servletJavaDirectory(path)
              : purpose === "jspBean"
                ? !!jspJavaDirectory(path)
                : /\.java$/i.test(path),
          )
          .optional(),
        symbolConfigs: symbolConfigVersions.optional(),
        symbolMissingSources: symbolMissingSources.optional(),
        gradleCatalogReference: z
          .strictObject({
            line: z.int().positive(),
            column: z.int().positive(),
          })
          .optional(),
        mavenPomReference: z
          .strictObject({
            line: z.int().positive(),
            column: z.int().positive(),
            chainVersion: fileVersion,
          })
          .optional(),
        webpackAlias: z
          .strictObject({
            requestId: z.uuid(),
            specifier: z.string().min(1).max(WEBPACK_SOURCE_MAX_BYTES),
            configPath: checkoutPath,
            configVersion: fileVersion,
          })
          .optional(),
      })
      .strict()
      .refine(
        (location) =>
          !location.fxmlScope ||
          (!!location.version &&
            !!location.sourceFile &&
            /\.fxml$/i.test(location.sourceFile.path) &&
            location.path.endsWith(".java")),
      )
      .refine(
        ({ version, path, sourceFile, javaSnapshot }) =>
          javaSnapshot?.purpose !== "servlet" ||
          (!!version &&
            !!sourceFile &&
            sourceFile.path === javaSnapshot.path &&
            !!javaSnapshot.directory &&
            javaSnapshot.directory ===
              servletJavaDirectory(javaSnapshot.path) &&
            javaSnapshot.directory === mainJavaRoot(path)),
      )
      .refine(
        ({ version, path, sourceFile, javaSnapshot, jspConfigVersion }) =>
          javaSnapshot?.purpose !== "jspBean" ||
          (!!version &&
            jspConfigVersion !== undefined &&
            sourceFile?.path === javaSnapshot.path &&
            !!javaSnapshot.directory &&
            javaSnapshot.directory === jspJavaDirectory(javaSnapshot.path) &&
            javaSnapshot.directory === mainJavaRoot(path)),
      ),
    z.literal(true).optional(),
  ]),
  write: z.tuple([sessionId, checkoutPath, z.string(), z.string()]),
  listFlywayCallbackEvents: z.tuple([]),
  previewFlywaySql: z.tuple([sessionId, flywaySqlRequest]),
  createFlywaySql: z.tuple([sessionId, z.uuid()]),
  cancelFlywaySqlPreview: z.tuple([sessionId, z.uuid()]),
  jobs: sessionRequest,
  runModuleTask: z.tuple([sessionId, taskKeySchema, taskKeySchema]),
  runKarmaTask: z.tuple([sessionId, taskKeySchema, taskKeySchema.optional()]),
  karmaResult: z.tuple([sessionId, z.uuid()]),
  measureReviewCoverage: z.tuple([
    sessionId,
    checkoutPath,
    gitRevision,
    fileVersion,
    z.uuid(),
  ]),
  cancelReviewCoverage: z.tuple([sessionId, z.uuid()]),
  gradleCatalog: z.tuple([
    sessionId,
    checkoutPath,
    fileVersion,
    z.int().positive(),
    z.int().positive(),
  ]),
  mavenDependencyDeclaration: z.tuple([
    sessionId,
    gitRevision,
    z.union([z.literal(""), modulePathSchema]),
    z.strictObject({
      groupId: dependencyField,
      artifactId: dependencyField,
      type: dependencyField,
      classifier: dependencyField.optional(),
    }),
  ]),
  mavenPom: z.tuple([
    sessionId,
    checkoutPath,
    fileVersion,
    z.int().positive(),
    z.int().positive(),
  ]),
  previewGradleDependencies: z.tuple([sessionId, gradleDependencyQuerySchema]),
  runGradleDependencies: z.tuple([sessionId, z.uuid()]),
  previewGradleTask: z.tuple([sessionId, gradleTaskQuerySchema]),
  runGradleTask: z.tuple([sessionId, z.uuid()]),
  cancelGradleConfirmation: z.tuple([sessionId, z.uuid()]),
  previewTaskRerun: z.tuple([sessionId, z.int().positive()]),
  rerunTask: z.tuple([
    sessionId,
    z.int().positive(),
    taskKeySchema,
    gitRevision,
    taskKeySchema.optional(),
    z.uuid().optional(),
  ]),
  quintChecks: z.tuple([sessionId, checkoutPath, invariantName]),
  inspect: sessionRequest,
  worktreeUsage: sessionRequest,
  candidateIndex: sessionRequest,
  createCandidates: z.tuple([
    sessionId,
    gitRevision,
    z.string().trim().min(1),
    candidateCount,
  ]),
  candidateBoard: z.tuple([z.uuid()]),
  reviewCandidate: z.tuple([z.uuid(), sessionId, gitRevision]),
  compareLiquibase: z.tuple([sessionId, liquibaseRequest, z.uuid()]),
  cancelLiquibase: z.tuple([sessionId, z.uuid()]),
  compareSpringModulith: z.tuple([
    sessionId,
    springModulithComparison,
    z.uuid(),
  ]),
  cancelSpringModulith: z.tuple([sessionId, z.uuid()]),
  springModulithSource: z.tuple([sessionId, springModulithSelection]),
  compareKustomize: z.tuple([sessionId, kustomizeRequest, z.uuid()]),
  cancelKustomize: z.tuple([sessionId, z.uuid()]),
  compareFlywayMigrations: z.tuple([sessionId, flywayReviewRequest, z.uuid()]),
  cancelFlywayMigrationReview: z.tuple([sessionId, z.uuid()]),
  gitStagedChanges: z.tuple([sessionId, z.uuid()]),
  gitStagedCommitRecovery: sessionRequest,
  gitStagedCommitAcknowledge: z.tuple([
    sessionId,
    z.uuid(),
    z.enum(["result", "history"]),
  ]),
  gitStagedCommitRecoveryReady: sessionRequest,
  gitStagedCommitPreview: z.tuple([
    sessionId,
    z.uuid(),
    z.string().max(MAX_STAGED_COMMIT_MESSAGE_BYTES),
  ]),
  gitStagedCommit: z.tuple([
    sessionId,
    z.uuid(),
    z.uuid(),
    z.string().max(MAX_STAGED_COMMIT_MESSAGE_BYTES),
  ]),
  gitStagedFile: z.tuple([sessionId, z.uuid(), checkoutPath]),
  gitStagedCancel: z.tuple([sessionId, z.uuid()]),
  gitStashList: sessionRequest,
  gitStashChanges: z.tuple([sessionId, gitRevision, z.uuid()]),
  gitStashCancel: z.tuple([sessionId, z.uuid()]),
  gitStashFile: z.tuple([
    sessionId,
    gitRevision,
    z.enum(["staged", "unstaged", "untracked"]),
    checkoutPath,
    z.uuid(),
  ]),
  conflictPaths: sessionRequest,
  conflictFile: fileRequest,
  stageConflict: z.tuple([
    sessionId,
    checkoutPath,
    z.string().regex(/^[a-f0-9]{64}$/),
  ]),
  fileStagePaths: sessionRequest,
  fileStagePreview: z.tuple([
    sessionId,
    checkoutPath,
    z.enum(["stage", "unstage"]),
  ]),
  fileStageApply: z.tuple([
    sessionId,
    checkoutPath,
    z.enum(["stage", "unstage"]),
    z.string().regex(/^[a-f0-9]{64}$/),
  ]),
  fileStageLast: sessionRequest,
  fileStageUndoPreview: z.tuple([sessionId, z.uuid()]),
  fileStageUndo: z.tuple([
    sessionId,
    z.uuid(),
    z.string().regex(/^[a-f0-9]{64}$/),
  ]),
  partialPaths: z.tuple([sessionId, gitRevision]),
  partialPreview: z.tuple([sessionId, checkoutPath, gitRevision]),
  partialApply: z.tuple([
    sessionId,
    checkoutPath,
    gitRevision,
    z.string().regex(/^[a-f0-9]{64}$/),
    z.int().nonnegative(),
    z.enum(["stage", "discard"]),
  ]),
  partialLast: sessionRequest,
  partialUndo: z.tuple([sessionId, z.uuid()]),
  plan: z.tuple([planOperation]),
  compareWorktrees: z.tuple([sessionId, sessionId]),
  branch: z.tuple([sessionId, z.string().min(1)]),
  previewCherryPick: z.tuple([sessionId, gitRevisionChoice, z.uuid()]),
  cancelCherryPick: z.tuple([sessionId, z.uuid()]),
  applyCherryPick: z.tuple([sessionId, z.uuid()]),
  gitRevisionRefs: sessionRequest,
  gitLineAuthorChanges: z.tuple([
    sessionId,
    gitRevision,
    gitRevision,
    z.uuid(),
  ]),
  gitLineAuthors: z.tuple([
    sessionId,
    checkoutPath,
    z.union([
      z.strictObject({
        tip: z.null(),
        source: z.string().max(8 * 1024 * 1024),
        line: z.int().positive(),
      }),
      z.strictObject({
        tip: gitRevision,
        source: z.null(),
        line: z.int().positive(),
      }),
    ]),
    z.uuid(),
  ]),
  gitSelectionHistory: z.tuple([
    sessionId,
    checkoutPath,
    z.strictObject({
      tip: gitRevision.nullable(),
      source: z.string().max(8 * 1024 * 1024),
      start: z.int().positive(),
      end: z.int().positive(),
    }),
    z.uuid(),
  ]),
  gitCommitHistoryRefs: z.tuple([sessionId, z.uuid()]),
  gitCommitHistory: z.tuple([
    sessionId,
    gitRevisionChoice,
    checkoutPath.nullable(),
    z.uuid(),
  ]),
  gitExclusiveCommits: z.tuple([
    sessionId,
    gitRevisionChoice,
    gitRevisionChoice,
    z.enum(["before", "after"]),
    historyCursor,
    z.uuid(),
  ]),
  gitCommitHistorySearch: z.tuple([
    sessionId,
    z
      .strictObject({
        tip: gitRevision,
        path: checkoutPath.nullable(),
        query: z.string(),
        author: z.string(),
        code: historyCode.optional(),
        dates: z
          .strictObject({
            from: commitHistoryDate,
            through: commitHistoryDate,
            timeZone: z.string().refine((timeZone) => {
              try {
                new Intl.DateTimeFormat("sv-SE", { timeZone });
                return true;
              } catch {
                return false;
              }
            }),
          })
          .refine(
            ({ from, through }) =>
              Boolean(from || through) &&
              (!from || !through || from <= through),
          )
          .optional(),
      })
      .refine(({ path, code }) => !code || path === null),
    historyCursor,
    z.uuid(),
  ]),
  gitContainingBranches: z.tuple([sessionId, gitRevision, z.uuid()]),
  gitCommitHistoryChanges: z.tuple([
    sessionId,
    gitRevision,
    z.uuid(),
    historyCode.optional(),
  ]),
  gitCommitHistoryFile: z.tuple([
    sessionId,
    gitRevision,
    gitRevision,
    checkoutPath.nullable(),
    checkoutPath.nullable(),
    z.uuid(),
  ]),
  gitCommitHistoryCancel: z.tuple([sessionId, z.uuid()]),
  gitRevisionComparison: z.tuple([
    sessionId,
    gitRevisionChoice,
    gitRevisionChoice,
  ]),
  cancelJavaTraceRead: z.tuple([sessionId, z.uuid()]),
  javaTraceSource: z.tuple([sessionId, z.uuid(), gitRevision, checkoutPath]),
  javaTraceSources: z.tuple([
    sessionId,
    z.uuid(),
    gitRevision.optional(),
    checkoutPath,
    z.string().min(1).optional(),
    checkoutPath.optional(),
  ]),
  gitRevisionFile: z.tuple([
    sessionId,
    gitRevision,
    gitRevision,
    checkoutPath.nullable(),
    checkoutPath.nullable(),
  ]),
  localWorkItems: sessionRequest,
  saveLocalWorkItem: z.tuple([sessionId, localWorkItemOperation]),
  localWorkItemSaveResult: z.tuple([sessionId, z.uuid()]),
  localWorkItemDiff: z.tuple([sessionId, z.uuid(), z.uuid()]),
  changes: z.tuple([
    sessionId,
    gitRevision,
    gitRevision,
    z.boolean().optional(),
  ]),
  lineOrigin: z.tuple([
    sessionId,
    z.strictObject({
      path: checkoutPath,
      oldPath: checkoutPath,
      base: gitRevision,
      target: gitRevision,
      head: gitRevision.optional(),
      side: z.enum(["old", "new"]),
      line: z.int().positive(),
      code: z.string().max(8 * 1024 * 1024),
    }),
  ]),
  commitOriginPatch: z.tuple([sessionId, gitRevision]),
  snapshotFile: z.tuple([sessionId, gitRevision, checkoutPath]),
  sarifSource: z.tuple([
    sessionId,
    checkoutPath,
    z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("supplied"), revision: gitRevision }),
      z.strictObject({
        kind: z.literal("recorded"),
        revision: gitRevision,
        repositoryUri: z.string().min(1).max(4096),
      }),
    ]),
  ]),
  checkpointFile: z.tuple([sessionId, gitRevision, checkoutPath]),
  checkCheckpointReplacement: z.tuple([sessionId, gitRevision, checkoutPath]),
  testSource: z.tuple([sessionId, z.uuid(), gitRevision, checkoutPath]),
  diff: z.tuple([
    sessionId,
    gitRevision,
    gitRevision,
    checkoutPath,
    checkoutPath,
  ]),
  terminal: z.tuple([
    sessionId,
    z.number(),
    z.number(),
    z.boolean().optional(),
    z.uuid().optional(),
  ]),
  terminalDrained: z.tuple([sessionId, z.uuid()]),
  input: z.tuple([sessionId, z.string()]),
} satisfies {
  [operation in keyof DesktopOperations]-?: z.ZodType<
    Parameters<NonNullable<DesktopOperations[operation]>>
  >;
};

function isOperation(key: unknown): key is keyof DesktopOperations {
  return typeof key === "string" && Object.hasOwn(requestSchemas, key);
}

export function dispatchDesktopRequest(
  handlers: DesktopHandlers & Partial<VitePreviewApi>,
  key: unknown,
  args: unknown[],
) {
  if (!isOperation(key) || !Object.hasOwn(handlers, key))
    throw Error("無効なリクエストです。");
  const handler = handlers[key];
  if (typeof handler !== "function") throw Error("無効なリクエストです。");
  const parsed = requestSchemas[key].safeParse(args);
  // Do not include rejected prompt text, code or terminal input in IPC errors.
  if (!parsed.success) throw Error(`引数が不正です（${key}）。`);
  return Reflect.apply(handler, handlers, parsed.data);
}
