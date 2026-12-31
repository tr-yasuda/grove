import { localWorkItemsApi } from "../localWorkItems/api.ts";
import { resolve } from "node:path";
import { nextRoutes } from "../nextRoutes/routes.ts";
import { searchThymeleafFragment } from "../thymeleaf/fragmentTask.ts";
import { findJspBean } from "../jsp/beanNavigation.ts";
import { jspJavaDirectory } from "../java/webappLayout.ts";
import { findJspInclude } from "../jsp/includeNavigation.ts";
import { matchesJspConfiguration } from "../jsp/webConfigurationFile.ts";
import { servletNavigation } from "../java/servlet/navigation.ts";
import { matchesFxmlControllerSources } from "../java/fxml/controllerSources.ts";
import { angularRelatedFiles } from "../angular/relatedFiles.ts";
import { searchText, type SearchTextCursor } from "./searchText.ts";
import { searchTodos, type TodoSearchFilters } from "./searchTodos.ts";
import {
  fileTextVersion,
  readWorktreeLocation,
  type WorktreeLocation,
} from "../editor/location.ts";
import { impactApi, impactSourceApi } from "../impact/api.ts";
import { partialApi } from "./partial.ts";
import { fileStageApi } from "./fileStage.ts";
import {
  checkCheckpointReplacement,
  readCheckpointFile,
} from "./checkpointHistory.ts";
import { compareWorktrees } from "./conflicts.ts";
import { snapshotFile } from "../git/diff.ts";
import { stashApi } from "./stash.ts";
import { stagedReviewApi } from "./stagedReview.ts";
import {
  compareGitRevisions,
  gitRevisionFile,
  listGitRevisionRefs,
} from "../git/revisionComparison.ts";
import {
  commitOriginPatch,
  lineOrigin,
  type LineOrigin,
  type LineOriginSelection,
} from "../review/lineOrigin.ts";
import { git as gitCommand } from "../git/cli.ts";
import {
  conflictingPaths,
  previewConflict,
  stageResolvedConflict,
} from "../git/workingConflicts.ts";
import { revision, validatePath } from "../git/validation.ts";
import { worktreeInventory } from "./inventory.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { image } from "../preview/images.ts";
import {
  sqliteSnapshot,
  sqliteSnapshotPair,
} from "../preview/sqliteSnapshot.ts";
import { bytecode, diagnose } from "../java/java.ts";
import { MAX_JAVA_BUNDLE_SOURCE_BYTES } from "../java/javaBundleReferenceParser.ts";
import { javaBinaryApi } from "../java/binaryApi.ts";
import {
  faceletsJavaRoot,
  mainJavaRoot,
  verifyJavaSourceSnapshot,
} from "../java/jpaSources.ts";
import { javaHierarchyNavigation } from "../java/hierarchy/navigation.ts";
import { cdiNavigation } from "../java/cdi/navigation.ts";
import { javaTraceApi } from "../java/traceApi.ts";
import {
  directDependencyLine,
  type DependencyCoordinate,
} from "../mavenPom/pom.ts";
import { quintJobs } from "../build/quint.ts";
import {
  MAX_POM_BYTES,
  findMavenPom,
  matchesMavenPomLocation,
} from "../mavenPom/navigation.ts";
import {
  findGradleCatalog,
  matchesGradleCatalogLocation,
} from "../gradleCatalog/navigation.ts";
import { availableWorktreeJobs } from "../build/jobs.ts";
import {
  verifySarifRevision,
  type SarifSourceRevision,
} from "../build/sarifSource.ts";
import { indentation } from "../editor/indentation.ts";
import { readSpringConfiguration } from "../editor/springMetadata.ts";
import {
  matchSymbolConfigVersions,
  readSymbolConfigFile,
  type SymbolConfigVersion,
} from "../editor/symbolConfigFiles.ts";
import type { Store } from "../../store.ts";
import * as git from "../../git.ts";
import {
  findNewSymbolSources,
  verifySymbolSourceVersions,
  readSymbolSource,
  type SymbolSourceVersion,
} from "../editor/symbolSourceFiles.ts";
import { javaBundleReferenceApi } from "../resourceBundles/javaReference.ts";
import { resourceBundleReport } from "../resourceBundles/report.ts";
import type {
  BundleIssue,
  BundleReport,
  BundleRequest,
} from "../resourceBundles/contracts.ts";
import { inspectCheckout } from "../git/checkpoint.ts";
import { lookupWebpackImport } from "../webpack/lookup.ts";
import type {
  WebpackAliasResult,
  WebpackImportRequest,
} from "../webpack/contracts.ts";
import { lookupDependencyType } from "../editor/dependencyTypeLookup.ts";
import {
  findAngularJsControllers,
  findCustomElementRegistrations,
} from "../editor/htmlRegistrationSearch.ts";
import type { HtmlRegistrationQuery } from "../editor/htmlRegistrationContract.ts";
import type {
  DependencyTypeRequest,
  DependencyTypeResult,
} from "../editor/dependencyTypeContract.ts";
import { flywaySqlApi } from "../flyway/api.ts";
import { compareFlywayMigrations } from "../flyway/review.ts";
import type {
  FlywayReviewRequest,
  FlywayReviewResult,
} from "../flyway/reviewContract.ts";
import { springPointcutNavigation } from "../java/springPointcuts/navigation.ts";
import { springBeanNavigation } from "../java/springBeans/navigation.ts";
import { MarkupInspections } from "../java/markupInspections.ts";
import { resolveFaceletsReferences } from "../java/facelets/references.ts";
import { liquibaseReview } from "../liquibase/review.ts";
import { springModulithReview } from "../modulith/review.ts";
import { kustomizeReview } from "../kustomize/review.ts";
import { helmReviewApi } from "../helm/review.ts";
import {
  decodeEditorUtf8,
  decodeWorktreeText,
  type WorktreeTextEncoding,
} from "./textEncoding.ts";

export function workspaceApi(store: Store, busy: (id: string) => boolean) {
  let comparing = false;
  const dependencyLookups = new Set<string>();
  const inspectedReviewHeads = new Map<
    string,
    { tree: string; head: string }
  >();
  type ReadScan = {
    id: string;
    requestId?: string;
    controller: AbortController;
  };
  let closingEditorScans = false;
  const pendingEditorScans = new Set<Promise<unknown>>();
  const editorScans = {
    angular: new Map<string, ReadScan>(),
    htmlRegistration: new Map<string, ReadScan>(),
    next: new Map<string, ReadScan>(),
    webpack: new Map<string, ReadScan>(),
    thymeleaf: new Map<string, ReadScan>(),
    jspInclude: new Map<string, ReadScan>(),
    jspBean: new Map<string, ReadScan>(),
    flyway: new Map<string, ReadScan>(),
  };
  const activeScans = { text: new Map<string, ReadScan>(), ...editorScans };
  async function ownedCwd(id: string, signal?: AbortSignal) {
    const { cwd, repo } = store.get(id);
    await git.assertOwner(cwd, repo, undefined, undefined, signal);
    return cwd;
  }
  function hasCheckpoint(id: string, rev: string) {
    return store.points(id).some((point) => point.rev === rev);
  }
  function assertCheckpoint(id: string, rev: string) {
    if (!hasCheckpoint(id, rev))
      throw Error("このセッションのチェックポイントではありません。");
  }
  // Queue before the first await. A read must observe earlier editor saves,
  // and ownership can change while waiting for the checkout.
  async function queuedRead<T>(
    id: string,
    read: (cwd: string) => Promise<T>,
    signal?: AbortSignal,
  ) {
    const { cwd, repo } = store.get(id);
    return withWorktreeLock(cwd, async () => {
      signal?.throwIfAborted();
      await git.assertOwner(cwd, repo, undefined, undefined, signal);
      signal?.throwIfAborted();
      return read(cwd);
    });
  }
  async function runScan<T>(
    kind: keyof typeof activeScans,
    id: string,
    requestId: string | undefined,
    run: (signal: AbortSignal) => Promise<T>,
  ) {
    const worktree = resolve(store.get(id).cwd);
    const scans = activeScans[kind];
    scans.get(worktree)?.controller.abort();
    const controller = new AbortController();
    scans.set(worktree, { id, requestId, controller });
    try {
      return await run(controller.signal);
    } finally {
      if (scans.get(worktree)?.controller === controller)
        scans.delete(worktree);
    }
  }
  function scan<T>(
    kind: keyof typeof activeScans,
    id: string,
    requestId: string | undefined,
    read: (cwd: string, signal: AbortSignal) => Promise<T>,
  ) {
    return runScan(kind, id, requestId, (signal) =>
      queuedRead(id, (cwd) => read(cwd, signal), signal),
    );
  }
  const servlet = servletNavigation(store, queuedRead);
  const springBeans = springBeanNavigation(store);
  const facelets = new MarkupInspections(store, resolveFaceletsReferences);
  const springPointcuts = springPointcutNavigation(store);
  const javaHierarchy = javaHierarchyNavigation(store);
  const liquibase = liquibaseReview(queuedRead, hasCheckpoint);
  const kustomize = kustomizeReview(queuedRead, (id) => store.get(id).repo);
  const modulith = springModulithReview(queuedRead);
  const javaBinary = javaBinaryApi(queuedRead);
  const cdi = cdiNavigation(store);
  const bundleReference = javaBundleReferenceApi(queuedRead);
  const helmReview = helmReviewApi(queuedRead, (id) => store.get(id));
  const stagedReview = stagedReviewApi(store, busy, queuedRead);
  const flyway = flywaySqlApi(
    queuedRead,
    (id) => !busy(id) && !store.get(id).archived,
  );
  function cancelScan(
    kind: keyof typeof activeScans,
    id: string,
    requestId: string,
  ) {
    const active = activeScans[kind].get(resolve(store.get(id).cwd));
    if (active?.id === id && active.requestId === requestId)
      active.controller.abort();
  }
  async function runEditorScan<T>(
    kind: keyof typeof editorScans,
    id: string,
    requestId: string | undefined,
    run: (signal: AbortSignal) => Promise<T>,
  ) {
    if (closingEditorScans) throw Error("終了中です。");
    const result = runScan(kind, id, requestId, run);
    pendingEditorScans.add(result);
    try {
      return await result;
    } finally {
      pendingEditorScans.delete(result);
    }
  }
  function editorScan<T>(
    kind: keyof typeof editorScans,
    id: string,
    requestId: string | undefined,
    read: (cwd: string, signal: AbortSignal) => Promise<T>,
  ) {
    return runEditorScan(kind, id, requestId, (signal) =>
      queuedRead(id, (cwd) => read(cwd, signal), signal),
    );
  }
  function cancelEditorScans() {
    servlet.cancelAll();
    springBeans.cancelAll();
    springPointcuts.cancelAll();
    javaHierarchy.cancelAll();
    liquibase.cancelAll();
    kustomize.cancelAll();
    modulith.cancelAll();
    helmReview.cancelAll();
    bundleReference.cancelAll();
    cdi.cancelAll();
    facelets.cancelAll();
    for (const scans of Object.values(editorScans))
      for (const active of scans.values()) active.controller.abort();
  }
  async function shutdownEditorScans() {
    closingEditorScans = true;
    cancelEditorScans();
    await Promise.allSettled([
      ...pendingEditorScans,
      servlet.shutdown(),
      springBeans.shutdown(),
      springPointcuts.shutdown(),
      javaHierarchy.shutdown(),
      kustomize.shutdown(),
      liquibase.shutdown(),
      modulith.shutdown(),
      helmReview.shutdown(),
      bundleReference.shutdown(),
      cdi.shutdown(),
      facelets.shutdown(),
    ]);
  }
  const api = {
    diagnose,
    ...springBeans.api,
    ...springPointcuts.api,
    ...javaHierarchy.api,
    searchCdiInjection: cdi.searchCdiInjection,
    faceletsReferences: facelets.inspect,
    cancelFaceletsReferences: facelets.cancel,
    cancelCdiInjection: cdi.cancelCdiInjection,
    impact: impactApi(store),
    impactSource: impactSourceApi(store),
    ...partialApi(store, busy),
    ...fileStageApi(store, busy),
    ...stashApi(ownedCwd),
    ...stagedReview.api,
    ...localWorkItemsApi(store, queuedRead, hasCheckpoint),
    ...kustomize.api,
    compareFlywayMigrations: (
      id: string,
      request: FlywayReviewRequest,
      requestId: string,
    ) =>
      editorScan("flyway", id, requestId, async (cwd, signal) => {
        const verifyOwner = () =>
          git.assertOwner(
            cwd,
            store.get(id).repo,
            id.slice(0, 8),
            undefined,
            signal,
          );
        await verifyOwner();
        return compareFlywayMigrations(cwd, request, signal, verifyOwner);
      }).catch((error: unknown): FlywayReviewResult =>
        error instanceof Error && error.name === "AbortError"
          ? { kind: "cancelled" }
          : { kind: "input", side: "worktree" },
      ),
    cancelFlywayMigrationReview: (id: string, requestId: string) =>
      cancelScan("flyway", id, requestId),
    ...liquibase.api,
    ...modulith.api,
    conflictPaths: (id: string) => queuedRead(id, conflictingPaths),
    conflictFile: (id: string, path: string) =>
      queuedRead(id, (cwd) => previewConflict(cwd, path)),
    stageConflict: (id: string, path: string, token: string) => {
      const { cwd, repo } = store.get(id);
      const verifyOwner = () => git.assertOwner(cwd, repo, id.slice(0, 8));
      function verifyAvailable() {
        if (busy(id) || store.get(id).archived)
          throw Error(
            "実行中またはアーカイブ済みのセッションは操作できません。",
          );
      }
      return withWorktreeLock(cwd, async () => {
        await verifyOwner();
        verifyAvailable();
        await stageResolvedConflict(
          cwd,
          path,
          token,
          verifyOwner,
          verifyAvailable,
        );
      });
    },
    worktreeUsage: worktreeInventory(store),
    compareWorktrees: async (left: string, right: string) => {
      if (comparing) throw Error("作業ツリーを比較中です。");
      comparing = true;
      try {
        return await compareWorktrees(store.get(left), store.get(right));
      } finally {
        comparing = false;
      }
    },
    image: async (id: string, path: string) => image(await ownedCwd(id), path),
    bytecode: async (id: string, path: string) =>
      bytecode(await ownedCwd(id), path),
    ...javaBinary.api,
    quintChecks: (id: string, path: string, invariant: string) =>
      queuedRead(id, async (cwd) =>
        (await quintJobs(cwd, path, invariant)).map(
          ({ key, mode, command }) => ({ key, mode, command }),
        ),
      ),
    ...flyway.api,
    ...helmReview.api,
    jobs: (id: string) => queuedRead(id, availableWorktreeJobs),
    indentation: async (id: string, path: string) =>
      indentation(await ownedCwd(id), path),
    sqliteSnapshot: (id: string, path: string) =>
      queuedRead(id, (cwd) => sqliteSnapshot(cwd, path)),
    ...bundleReference.api,
    resourceBundle: (id: string, request: BundleRequest) =>
      queuedRead<BundleReport | BundleIssue>(id, async (cwd) => {
        if (request.reference) {
          if (request.root !== undefined || request.review)
            throw Error(
              "Java の翻訳参照は保存済みの基準バンドルから確認してください。",
            );
          const { path, version } = request.reference.sourceFile;
          const source = await git
            .read(cwd, path, MAX_JAVA_BUNDLE_SOURCE_BYTES)
            .catch(() => undefined);
          if (source === undefined || fileTextVersion(source) !== version)
            return { issue: "source-changed", path };
        }
        if (request.review) {
          const sessionStart = store.get(id).base;
          for (const rev of new Set([
            request.review.base,
            request.review.target,
          ]))
            if (rev !== sessionStart) assertCheckpoint(id, rev);
          const { base, target, oldPath } = request.review;
          if (oldPath && oldPath !== request.path) {
            const changed = await git.changes(cwd, base, target);
            if (
              !changed.some(
                (file) =>
                  file.status === "R" &&
                  file.path === request.path &&
                  file.oldPath === oldPath,
              )
            )
              throw Error(
                "比較した版で改名前のファイルを確認できませんでした。",
              );
          }
        }
        return resourceBundleReport(cwd, request);
      }),
    sqliteSnapshotPair: (id: string, before: string, after: string) =>
      queuedRead(id, (cwd) => sqliteSnapshotPair(cwd, before, after)),
    readSpringConfiguration: (id: string, path: string) =>
      queuedRead(id, (cwd) => readSpringConfiguration(cwd, path)),
    read: (id: string, path: string, maxBytes?: number) =>
      queuedRead(id, (cwd) => git.read(cwd, path, maxBytes)),
    readEditorText: (id: string, path: string) =>
      queuedRead(id, async (cwd) =>
        decodeEditorUtf8(await git.readBytes(cwd, path)),
      ),
    readWithEncoding: (
      id: string,
      path: string,
      encoding: WorktreeTextEncoding,
    ) =>
      queuedRead(id, async (cwd) => {
        try {
          return decodeWorktreeText(await git.readBytes(cwd, path), encoding);
        } catch (error) {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
            return { kind: "missing" } as const;
          throw error;
        }
      }),
    dependencyType: async (
      id: string,
      path: string,
      request: DependencyTypeRequest,
    ): Promise<DependencyTypeResult> => {
      const checkout = resolve(store.get(id).cwd);
      if (dependencyLookups.has(checkout)) return { status: "busy" };
      dependencyLookups.add(checkout);
      try {
        return await queuedRead(id, (root) =>
          lookupDependencyType({ root, path, request }),
        );
      } finally {
        dependencyLookups.delete(checkout);
      }
    },
    webpackImport: (
      id: string,
      path: string,
      request: WebpackImportRequest,
      requestId: string,
    ): Promise<WebpackAliasResult> =>
      editorScan("webpack", id, requestId, (root, signal) =>
        lookupWebpackImport({ root, path, request }, signal),
      ),
    cancelWebpackImport: (id: string, requestId: string) =>
      cancelScan("webpack", id, requestId),
    readSymbolConfig: (id: string, path: string) =>
      queuedRead(id, (cwd) => readSymbolConfigFile(cwd, path)),
    readSymbolSource: (id: string, path: string) =>
      queuedRead(id, (cwd) => readSymbolSource(cwd, path)),
    verifySymbolProject: (
      id: string,
      configs: readonly SymbolConfigVersion[],
      sources: readonly SymbolSourceVersion[],
      missing: readonly string[],
    ) =>
      queuedRead(id, async (cwd) => {
        const configsCurrent = await matchSymbolConfigVersions(cwd, configs);
        const sourceState = await verifySymbolSourceVersions(cwd, sources);
        const added = await findNewSymbolSources(cwd, missing);
        return {
          current: configsCurrent && sourceState.current && added.length === 0,
          added,
          removed: sourceState.removed,
        };
      }),
    verifySymbolConfigs: (
      id: string,
      configs: readonly SymbolConfigVersion[],
      missing: readonly string[] = [],
    ) =>
      queuedRead(
        id,
        async (cwd) =>
          (await matchSymbolConfigVersions(cwd, configs)) &&
          (await findNewSymbolSources(cwd, missing)).length === 0,
      ),
    searchText: (
      id: string,
      query: string,
      cursor?: SearchTextCursor,
      requestId?: string,
    ) =>
      scan("text", id, requestId, (cwd, signal) =>
        searchText(cwd, id, query, cursor, signal),
      ),
    searchTodos: (
      id: string,
      filters: TodoSearchFilters,
      cursor?: SearchTextCursor,
      requestId?: string,
    ) => {
      const { base } = store.get(id);
      return scan("text", id, requestId, (cwd, signal) =>
        searchTodos(cwd, id, base, filters, cursor, signal),
      );
    },
    cancelTextSearch: (id: string, requestId: string) =>
      cancelScan("text", id, requestId),
    jspInclude: (
      id: string,
      path: string,
      version: string,
      line: number,
      column: number,
      requestId: string,
    ) =>
      editorScan("jspInclude", id, requestId, (cwd, signal) =>
        findJspInclude(cwd, path, version, line, column, signal),
      ),
    jspBean: (
      id: string,
      path: string,
      version: string,
      line: number,
      column: number,
      requestId: string,
    ) =>
      runEditorScan("jspBean", id, requestId, (signal) =>
        findJspBean(
          id,
          { path, version, line, column },
          signal,
          (read) => queuedRead(id, read, signal),
          () => Boolean(store.get(id).archived),
        ),
      ),
    cancelJspBean: (id: string, requestId: string) =>
      cancelScan("jspBean", id, requestId),
    cancelJspInclude: (id: string, requestId: string) =>
      cancelScan("jspInclude", id, requestId),
    thymeleafFragment: (
      id: string,
      path: string,
      version: string,
      line: number,
      column: number,
      requestId: string,
    ) =>
      editorScan("thymeleaf", id, requestId, (cwd, signal) =>
        searchThymeleafFragment(
          { cwd, session: id, path, version, line, column },
          signal,
        ),
      ),
    cancelThymeleafFragment: (id: string, requestId: string) =>
      cancelScan("thymeleaf", id, requestId),
    mavenDependencyDeclaration: async (
      id: string,
      rev: string,
      modulePath: string,
      target: DependencyCoordinate,
    ) => {
      const path = modulePath ? modulePath + "/pom.xml" : "pom.xml";
      const file = await snapshotFile(await ownedCwd(id), rev, path, {
        localOnly: true,
      });
      if (
        !file.exists ||
        file.symlink ||
        Buffer.byteLength(file.text) > MAX_POM_BYTES
      )
        return;
      return directDependencyLine(file.text, target);
    },
    mavenPom: (
      id: string,
      path: string,
      version: string,
      line: number,
      column: number,
    ) =>
      queuedRead(id, async (cwd) => {
        if (store.get(id).archived)
          throw Error("アーカイブ済みのセッションです。");
        const found = await findMavenPom(cwd, id, path, version, line, column);
        if (store.get(id).archived)
          throw Error("アーカイブ済みのセッションです。");
        return found;
      }),
    gradleCatalog: (
      id: string,
      path: string,
      version: string,
      line: number,
      column: number,
    ) =>
      queuedRead(id, async (cwd) => {
        if (store.get(id).archived)
          throw Error("アーカイブ済みのセッションです。");
        const found = await findGradleCatalog(
          cwd,
          id,
          path,
          version,
          line,
          column,
        );
        if (store.get(id).archived)
          throw Error("アーカイブ済みのセッションです。");
        return found;
      }),
    angularRelatedFiles: (
      id: string,
      path: string,
      version: string,
      requestId: string,
    ) =>
      editorScan("angular", id, requestId, (cwd, signal) =>
        angularRelatedFiles(cwd, id, path, version, signal),
      ),
    cancelAngularRelatedFiles: (id: string, requestId: string) =>
      cancelScan("angular", id, requestId),
    findCustomElementRegistrations: (
      id: string,
      requestId: string,
      query: HtmlRegistrationQuery,
    ) =>
      editorScan("htmlRegistration", id, requestId, (cwd, signal) =>
        findCustomElementRegistrations(cwd, id, query, signal),
      ),
    cancelCustomElementSearch: (id: string, requestId: string) =>
      cancelScan("htmlRegistration", id, requestId),
    findAngularJsControllers: (
      id: string,
      requestId: string,
      query: HtmlRegistrationQuery,
    ) =>
      editorScan("htmlRegistration", id, requestId, (cwd, signal) =>
        findAngularJsControllers(cwd, id, query, signal),
      ),
    cancelAngularJsControllerSearch: (id: string, requestId: string) =>
      cancelScan("htmlRegistration", id, requestId),
    nextRoutes: (id: string, requestId?: string) =>
      editorScan("next", id, requestId, (cwd, signal) =>
        nextRoutes(cwd, id, signal),
      ),
    cancelNextRoutes: (id: string, requestId: string) =>
      cancelScan("next", id, requestId),
    ...servlet.api,
    readWorktreeLocation: (location: WorktreeLocation, exactColumn?: true) => {
      const readLocation = async (cwd: string, signal?: AbortSignal) => {
        const snapshot = location.javaSnapshot;
        const requiresModuleScope =
          snapshot?.purpose === "hql" ||
          snapshot?.purpose === "springPointcuts";
        const servletSource = snapshot?.purpose === "servlet";
        const jspBeanSource = snapshot?.purpose === "jspBean";
        const scopedJavaSource = servletSource || jspBeanSource;
        if (
          jspBeanSource &&
          (location.jspConfigVersion === undefined ||
            snapshot.directory !== jspJavaDirectory(snapshot.path))
        )
          return undefined;
        if (
          requiresModuleScope &&
          (!location.version ||
            !snapshot.directory ||
            snapshot.directory !== mainJavaRoot(snapshot.path) ||
            snapshot.directory !== mainJavaRoot(location.path))
        )
          return undefined;
        if (
          snapshot?.purpose === "facelets" &&
          (!location.version ||
            !location.sourceFile ||
            !snapshot.directory ||
            snapshot.directory !== faceletsJavaRoot(location.sourceFile.path) ||
            snapshot.directory !== mainJavaRoot(location.path))
        )
          return undefined;
        const needsActiveSession =
          requiresModuleScope ||
          snapshot?.purpose === "springBeans" ||
          !!location.gradleCatalogReference ||
          !!location.mavenPomReference ||
          snapshot?.purpose === "hierarchy" ||
          snapshot?.purpose === "facelets" ||
          location.jspConfigVersion !== undefined ||
          scopedJavaSource;
        if (needsActiveSession && store.get(location.session).archived)
          return undefined;
        if (
          scopedJavaSource &&
          (!location.version ||
            location.sourceFile?.path !== snapshot.path ||
            !snapshot.directory ||
            snapshot.directory !== mainJavaRoot(location.path) ||
            !(await verifyJavaSourceSnapshot(cwd, snapshot, location.session)))
        )
          return undefined;
        if (
          location.fxmlScope &&
          !(await matchesFxmlControllerSources(cwd, location.fxmlScope))
        )
          return undefined;
        if (
          snapshot?.purpose === "facelets" &&
          !(await verifyJavaSourceSnapshot(cwd, snapshot, location.session))
        )
          return undefined;
        const result = await readWorktreeLocation(
          cwd,
          location,
          exactColumn,
        ).catch((error: unknown) => {
          if (location.mavenPomReference) return undefined;
          if (
            (requiresModuleScope ||
              snapshot?.purpose === "facelets" ||
              scopedJavaSource) &&
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
            return undefined;
          throw error;
        });
        signal?.throwIfAborted();
        if (
          result &&
          location.gradleCatalogReference &&
          !(await matchesGradleCatalogLocation(cwd, location))
        )
          return undefined;
        // The target read can overlap saves that add a nearer declaration in another POM.
        if (
          result &&
          location.mavenPomReference &&
          !(await matchesMavenPomLocation(cwd, location))
        )
          return undefined;
        if (result && location.webpackAlias && signal) {
          const { sourceFile, webpackAlias: expected } = location;
          if (!sourceFile) return undefined;
          const current = await lookupWebpackImport(
            {
              root: cwd,
              path: sourceFile.path,
              request: { specifier: expected.specifier },
            },
            signal,
          );
          signal.throwIfAborted();
          if (
            current.status !== "found" ||
            current.configPath !== expected.configPath ||
            current.configVersion !== expected.configVersion ||
            current.sourceVersion !== sourceFile.version ||
            current.path !== location.path ||
            current.version !== location.version
          )
            return { webpackAliasChanged: true as const };
        }
        if (
          result &&
          !scopedJavaSource &&
          location.javaSnapshot &&
          snapshot?.purpose !== "facelets" &&
          !(await verifyJavaSourceSnapshot(
            cwd,
            location.javaSnapshot,
            location.session,
          ))
        )
          return undefined;
        if (
          result &&
          location.jspConfigVersion !== undefined &&
          (!location.sourceFile ||
            !(await matchesJspConfiguration(
              cwd,
              location.sourceFile.path,
              location.path,
              location.jspConfigVersion,
              jspBeanSource,
            )))
        )
          return undefined;
        if (result && location.symbolConfigs) {
          if (!(await matchSymbolConfigVersions(cwd, location.symbolConfigs)))
            return { symbolConfigChanged: true as const };
          if (
            (
              await findNewSymbolSources(
                cwd,
                location.symbolMissingSources ?? [],
              )
            ).length > 0
          )
            return { symbolScopeChanged: true as const };
        }
        if (needsActiveSession && store.get(location.session).archived)
          return undefined;
        return result;
      };
      return location.webpackAlias
        ? editorScan(
            "webpack",
            location.session,
            location.webpackAlias.requestId,
            readLocation,
          )
        : queuedRead(location.session, readLocation);
    },
    write: async (id: string, path: string, expected: string, text: string) => {
      const { cwd, repo } = store.get(id);
      await git.write(cwd, path, expected, text, repo);
    },
    inspect: async (id: string) => {
      const session = store.get(id);
      const checkout = await inspectCheckout(session.cwd, session.repo);
      if (store.latestRevision(id) !== checkout.rev)
        store.point(id, checkout.rev, "Snapshot");
      if (checkout.originHead)
        inspectedReviewHeads.set(id, {
          tree: checkout.rev,
          head: checkout.originHead,
        });
      else inspectedReviewHeads.delete(id);
      return checkout;
    },
    branch: async (id: string, name: string) =>
      git.branchTip(await ownedCwd(id), name),
    gitRevisionRefs: async (id: string) =>
      listGitRevisionRefs(await ownedCwd(id)),
    gitRevisionComparison: async (id: string, before: string, after: string) =>
      compareGitRevisions(await ownedCwd(id), before, after),
    ...javaTraceApi(ownedCwd),
    gitRevisionFile: async (
      id: string,
      before: string,
      after: string,
      oldPath: string | null,
      path: string | null,
    ) => gitRevisionFile(await ownedCwd(id), before, after, oldPath, path),
    changes: async (
      id: string,
      base: string,
      target: string,
      includeVersions?: boolean,
    ) => git.changes(await ownedCwd(id), base, target, includeVersions),
    lineOrigin: async (
      id: string,
      selection: LineOriginSelection,
    ): Promise<LineOrigin> => {
      const cwd = await ownedCwd(id);
      const inspected = inspectedReviewHeads.get(id);
      if (
        selection.side === "new" &&
        selection.head &&
        (inspected?.tree !== selection.target ||
          inspected.head !== selection.head)
      )
        return { kind: "unavailable" };
      return lineOrigin(cwd, selection);
    },
    commitOriginPatch: async (id: string, commit: string) =>
      commitOriginPatch(await ownedCwd(id), commit),
    snapshotFile: async (id: string, rev: string, path: string) =>
      snapshotFile(await ownedCwd(id), rev, path),
    sarifSource: async (
      id: string,
      path: string,
      selection: SarifSourceRevision,
    ) =>
      queuedRead(id, async (cwd) => {
        const issue = await verifySarifRevision(
          cwd,
          store.get(id).repo,
          selection,
          selection.kind === "supplied" &&
            store.points(id).some((point) => point.rev === selection.revision),
        );
        if (issue) return { unavailable: issue };
        const file = await readCheckpointFile(cwd, selection.revision, path, {
          recordedOnly: true,
        });
        if (file.symlink) return { unavailable: "symlink" as const };
        if (!file.exists) return { unavailable: "missing" as const };
        if (file.blocked) return { unavailable: file.blocked };
        return { text: file.text };
      }),
    checkpointFile: async (id: string, rev: string, path: string) => {
      const cwd = await ownedCwd(id);
      assertCheckpoint(id, rev);
      return readCheckpointFile(cwd, rev, path);
    },
    checkCheckpointReplacement: (id: string, rev: string, path: string) =>
      queuedRead(id, (cwd) => {
        assertCheckpoint(id, rev);
        return checkCheckpointReplacement(cwd, rev, path);
      }),
    testSource: async (
      id: string,
      runId: string,
      before: string,
      path: string,
    ) => {
      const cwd = await ownedCwd(id);
      const after = store.testAfterRevision(id, runId, before);
      if (!after) return { unavailable: "unchecked" as const };
      validatePath(path);
      try {
        if (
          before !== after &&
          (
            await gitCommand(cwd, [
              "--no-replace-objects",
              "diff",
              "--name-only",
              "--no-renames",
              "-z",
              revision(before),
              revision(after),
              "--",
              path,
            ])
          ).length > 0
        )
          return { unavailable: "changed" as const };
        for (const tree of new Set([before, after])) {
          // A driver can be named "unspecified" or "unset". Only --all
          // distinguishes an absent filter from a driver with that name.
          const attributes = await gitCommand(cwd, [
            "--no-replace-objects",
            "check-attr",
            `--source=${revision(tree)}`,
            "-z",
            "--all",
            "--",
            path,
          ]);
          // Only attribute names are ASCII. Values can contain arbitrary bytes.
          const fields = attributes.toString("latin1").split("\0");
          if (
            fields.some((field, index) => index % 3 === 1 && field === "filter")
          )
            return { unavailable: "filtered" as const };
        }
      } catch {
        return { unavailable: "unchecked" as const };
      }
      return snapshotFile(cwd, before, path);
    },
    diff: async (
      id: string,
      base: string,
      target: string,
      path: string,
      oldPath: string,
    ) => {
      const cwd = await ownedCwd(id);
      const [before, after] = await Promise.all([
        git.content(cwd, base, oldPath),
        git.content(cwd, target, path),
      ]);
      return { before, after };
    },
  };
  return {
    api,
    committing: stagedReview.committing,
    resetFlywaySqlPreviews: flyway.reset,
    shutdownJavaBinaryViews: javaBinary.shutdown,
    cancelJavaBinaryViews: javaBinary.cancelAll,
    cancelEditorScans,
    shutdownEditorScans,
  };
}
