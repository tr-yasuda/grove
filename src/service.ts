import { SpringProjects } from "./modules/springInitializr/requests.ts";
import type { SpringProjectRequest } from "./modules/springInitializr/request.ts";
import { springInitializrOptions } from "./modules/springInitializr/client.ts";
import { dockerComposeServices } from "./modules/compose/api.ts";
import { plan } from "./modules/planning/plan.ts";
import { candidateApi } from "./modules/candidates/api.ts";
import { comparisonApi } from "./modules/build/comparisons.ts";
import { ReviewCoverage } from "./modules/build/reviewCoverage.ts";
import {
  confirmedTaskApi,
  GradleConfirmations,
} from "./modules/build/confirmedTasks.ts";
import { currentUsage, usageHistory } from "./persistence/usage.ts";
import { GitHubDelivery } from "./modules/github/delivery.ts";
import { githubApi } from "./modules/github/api.ts";
import { links } from "./modules/github/links.ts";
import { LocalHttp } from "./modules/http/api.ts";
import { HttpMocks } from "./modules/http/mock.ts";
import { gitLabApi } from "./modules/gitlab/api.ts";

import { reanchorDraft } from "./modules/review/reanchor.ts";
import { forkHistory, forkOrigin } from "./modules/provisioning/fork.ts";
import type { Provider } from "./modules/sessions/session.ts";
import { CherryPick } from "./modules/provisioning/cherryPick.ts";
import { SessionRegistration } from "./modules/provisioning/registration.ts";
import { Store, type Comment } from "./store.ts";
import { TurnCoordinator } from "./modules/execution/TurnCoordinator.ts";
import { LombokSources } from "./modules/java/lombokSources.ts";
import { JavaRuns } from "./modules/java/runApi.ts";
import { dirname, join, resolve } from "node:path";
import { QuarkusDevRuns } from "./modules/quarkusDev/api.ts";
import { TomcatWars } from "./modules/tomcatWar/api.ts";
import { FxmlInspections } from "./modules/java/fxml/api.ts";
import { JpaInspections } from "./modules/java/jpaInspections.ts";
import { JavaValueFlowChecks } from "./modules/java/javaValueFlowChecks.ts";
import { JavaCodePatternChecks } from "./modules/java/javaCodePatternChecks.ts";
import { JavaStructureChecks } from "./modules/java/javaStructureChecks.ts";
import { JavaHttpChecks } from "./modules/java/javaHttpChecks.ts";
import { SpringKafkaTopics } from "./modules/java/springKafkaTopics.ts";
import { NodeRuns } from "./modules/nodeRun/api.ts";
import type { RunningProgram } from "./modules/runningPrograms/summary.ts";
import { EslintChecks } from "./modules/editor/eslint.ts";
import { JshintChecks } from "./modules/editor/jshint.ts";
import { StylelintChecks } from "./modules/editor/stylelint.ts";
import { ShellChecks } from "./modules/editor/shellCheck.ts";
import { KubernetesPods } from "./modules/kubernetes/api.ts";
import type { ApproveKubernetes } from "./modules/kubernetes/contracts.ts";
import { JfrInspections } from "./modules/jfr/inspections.ts";
import { KotlinChecks } from "./modules/kotlin/checks.ts";
import { KotlinPsiChecks } from "./modules/kotlin/psiChecks.ts";
import { ShfmtFormats } from "./modules/editor/shfmt.ts";
import { PrettierFormats } from "./modules/editor/prettier.ts";
import { workspaceApi } from "./modules/workspace/api.ts";
import { ProjectReplace } from "./modules/workspace/projectReplace.ts";
import { GitHistoryReads } from "./modules/workspace/gitHistory.ts";
import { LanguageServers } from "./modules/lsp/LanguageServers.ts";
export class Service {
  readonly store: Store;
  readonly springProjects = new SpringProjects();
  readonly api: ReturnType<Service["compose"]>;
  private readonly http: LocalHttp;
  private readonly httpMocks: HttpMocks;
  private readonly composeServices: ReturnType<typeof dockerComposeServices>;
  private readonly registration: SessionRegistration;
  private readonly cherryPick: CherryPick;
  private readonly turns: TurnCoordinator;
  private readonly reviewCoverage: ReviewCoverage;
  private readonly eslint: EslintChecks;
  private readonly stylelint: StylelintChecks;
  private readonly jshint: JshintChecks;
  private readonly shellChecks: ShellChecks;
  private readonly javaRuns: JavaRuns;
  readonly tomcatWars: TomcatWars;
  readonly quarkusDev: QuarkusDevRuns;
  private readonly fxml: FxmlInspections;
  private readonly lombok: LombokSources;
  private readonly jpa: JpaInspections;
  private readonly javaHttp = new JavaHttpChecks();
  private readonly springKafka: SpringKafkaTopics;
  private readonly javaValueFlows = new JavaValueFlowChecks();
  private readonly javaCodePatterns = new JavaCodePatternChecks();
  private readonly javaStructure = new JavaStructureChecks();
  private readonly kotlin: KotlinChecks;
  private readonly kotlinPsi: KotlinPsiChecks;
  private readonly jfr: JfrInspections;
  private readonly kubernetes: KubernetesPods;
  private readonly prettier: PrettierFormats;
  private readonly shfmt: ShfmtFormats;
  private readonly replacements: ProjectReplace;
  private readonly nodeRuns: NodeRuns;
  private readonly languageServers: LanguageServers;
  private readonly gitHistory: GitHistoryReads;
  private readonly workspace: ReturnType<typeof workspaceApi>;
  private readonly gradleConfirmations = new GradleConfirmations();
  private readonly notify: (id: string) => void;
  constructor(
    path: string,
    notify: (id: string) => void,
    chooseJfr?: () => Promise<string | undefined>,
    approveKubernetes?: ApproveKubernetes,
  ) {
    this.store = new Store(path);
    this.tomcatWars = new TomcatWars(this.store);
    this.quarkusDev = new QuarkusDevRuns(
      this.store,
      join(dirname(resolve(path)), "quarkus-maven"),
    );
    this.fxml = new FxmlInspections(this.store);
    this.jpa = new JpaInspections(this.store);
    this.springKafka = new SpringKafkaTopics(this.store);
    this.lombok = new LombokSources(this.store);
    this.gitHistory = new GitHistoryReads(this.store);
    this.notify = notify;
    this.httpMocks = new HttpMocks(this.store);
    this.http = new LocalHttp(this.store, this.httpMocks);
    this.composeServices = dockerComposeServices(this.store);
    this.languageServers = new LanguageServers(this.store);
    this.registration = new SessionRegistration(this.store);
    this.cherryPick = new CherryPick(this.store, this.registration);
    this.turns = new TurnCoordinator(this.store, notify);
    const turnBusy = (id: string) =>
      this.turns.isClosing ||
      this.tasks.has(id) ||
      this.turns.hasPendingOutcome(id);
    const runningCode = (id: string) =>
      turnBusy(id) ||
      this.reviewCoverage.busy(id) ||
      this.javaRuns.busy(id) ||
      this.nodeRuns.busy(id);
    const runningTools = (id: string) =>
      turnBusy(id) ||
      this.reviewCoverage.busy(id) ||
      this.eslint.busy(id) ||
      this.stylelint.busy(id) ||
      this.jshint.busy(id) ||
      this.prettier.busy(id) ||
      this.shfmt.busy(id);
    this.workspace = workspaceApi(this.store, turnBusy);
    this.eslint = new EslintChecks(
      this.store,
      (id) =>
        runningCode(id) ||
        this.stylelint.busy(id) ||
        this.jshint.busy(id) ||
        this.prettier.busy(id) ||
        this.shfmt.busy(id),
    );
    this.stylelint = new StylelintChecks(
      this.store,
      (id) =>
        runningCode(id) ||
        this.eslint.busy(id) ||
        this.jshint.busy(id) ||
        this.prettier.busy(id) ||
        this.shfmt.busy(id),
    );
    this.jshint = new JshintChecks(
      this.store,
      (id) =>
        runningCode(id) ||
        this.eslint.busy(id) ||
        this.stylelint.busy(id) ||
        this.prettier.busy(id) ||
        this.shfmt.busy(id),
    );
    this.prettier = new PrettierFormats(
      this.store,
      (id) =>
        runningCode(id) ||
        this.eslint.busy(id) ||
        this.stylelint.busy(id) ||
        this.jshint.busy(id) ||
        this.shfmt.busy(id),
    );
    this.shfmt = new ShfmtFormats(
      this.store,
      (id) =>
        runningCode(id) ||
        this.eslint.busy(id) ||
        this.stylelint.busy(id) ||
        this.jshint.busy(id) ||
        this.prettier.busy(id),
    );
    this.nodeRuns = new NodeRuns(
      this.store,
      (id) => runningTools(id) || this.javaRuns.busy(id),
    );
    this.javaRuns = new JavaRuns(
      this.store,
      (id) => runningTools(id) || this.nodeRuns.busy(id),
    );
    this.reviewCoverage = new ReviewCoverage(
      this.store,
      (id) =>
        turnBusy(id) ||
        this.eslint.busy(id) ||
        this.stylelint.busy(id) ||
        this.jshint.busy(id) ||
        this.prettier.busy(id) ||
        this.shfmt.busy(id) ||
        this.nodeRuns.busy(id) ||
        this.javaRuns.busy(id),
    );
    this.replacements = new ProjectReplace(this.store, turnBusy);
    this.kotlin = new KotlinChecks(this.store);
    this.shellChecks = new ShellChecks(this.store);
    this.kotlinPsi = new KotlinPsiChecks((id) => this.store.get(id));
    this.jfr = new JfrInspections(this.store, chooseJfr);
    this.kubernetes = new KubernetesPods(this.store, approveKubernetes);
    this.api = this.compose();
  }
  get tasks() {
    return this.turns.tasks;
  }
  get hasPendingOutcomes() {
    return this.turns.hasPendingOutcomes;
  }
  retryAfterShutdown() {
    this.turns.retryAfterShutdown();
  }
  cancelEditorLintChecks() {
    this.eslint.cancelAll();
    this.stylelint.cancelAll();
    this.jshint.cancelAll();
    this.shellChecks.cancelAll();
  }
  get hasJavaRuns() {
    return this.javaRuns.active;
  }
  get hasUnconfirmedJavaExit() {
    return this.javaRuns.unconfirmedExit;
  }
  retryJavaRunCleanup() {
    return this.javaRuns.retryUnconfirmedExit();
  }
  resetJavaRunRequests() {
    this.javaRuns.resetRequests();
  }
  cancelFxmlInspections() {
    this.fxml.cancelAll();
  }
  cancelLombokSources() {
    this.lombok.cancelAll();
  }
  cancelJpaInspections() {
    this.jpa.cancelAll();
  }
  cancelJavaHttpChecks() {
    this.javaHttp.cancelAll();
  }
  cancelSpringKafkaTopics() {
    this.springKafka.cancelAll();
  }
  cancelJavaCodePatternChecks() {
    this.javaCodePatterns.cancelAll();
    this.javaValueFlows.cancelAll();
  }
  cancelJavaStructureChecks() {
    this.javaStructure.cancelAll();
  }
  cancelKotlinChecks() {
    this.kotlin.cancelAll();
    this.kotlinPsi.cancelAll();
  }
  cancelKubernetesReads() {
    this.kubernetes.cancelAll();
  }
  cancelJfrAnalysis() {
    this.jfr.cancel();
  }
  resetLanguageServers() {
    this.languageServers.reset();
  }
  cancelPrettierFormats() {
    this.prettier.cancelAll();
  }
  cancelShfmtFormats() {
    this.shfmt.cancelAll();
  }
  get hasActiveNodeRuns() {
    return this.nodeRuns.active;
  }
  cancelNodeRuns() {
    this.nodeRuns.cancelAll();
  }
  retryScriptRunShutdown() {
    return this.nodeRuns.retryShutdown();
  }
  get hasActiveReviewCoverage() {
    return this.reviewCoverage.active;
  }
  cancelReviewCoverage() {
    this.reviewCoverage.cancelAll();
  }
  resetGradleConfirmation() {
    this.gradleConfirmations.reset();
  }
  cancelGitHistoryReads() {
    this.gitHistory.cancelAll();
  }
  cancelEditorScans() {
    this.workspace.cancelEditorScans();
  }
  resetFlywaySqlPreviews() {
    this.workspace.resetFlywaySqlPreviews();
  }
  cancelJavaBinaryViews() {
    this.workspace.cancelJavaBinaryViews();
  }
  async shutdown() {
    this.kubernetes.shutdown();
    this.resetCherryPickPreview();
    this.resetGradleConfirmation();
    this.resetFlywaySqlPreviews();
    this.resetHttpRequests();
    const editorScansShutdown = this.workspace.shutdownEditorScans();
    await Promise.all([
      this.turns.shutdown(),
      this.gitHistory.shutdown(),
      this.replacements.shutdown(),
      this.reviewCoverage.shutdown(),
      this.eslint.shutdown(),
      this.stylelint.shutdown(),
      this.jshint.shutdown(),
      this.shellChecks.shutdown(),
      this.kotlin.shutdown(),
      this.kotlinPsi.shutdown(),
      this.jfr.shutdown(),
      this.prettier.shutdown(),
      this.shfmt.shutdown(),
      this.nodeRuns.shutdown(),
      this.javaRuns.shutdown(),
      this.tomcatWars.shutdown(),
      this.quarkusDev.shutdown(),
      this.lombok.shutdown(),
      this.javaHttp.shutdown(),
      this.springKafka.shutdown(),
      this.fxml.shutdown(),
      this.jpa.shutdown(),
      this.javaStructure.shutdown(),
      this.javaCodePatterns.shutdown(),
      this.javaValueFlows.shutdown(),
      this.workspace.shutdownJavaBinaryViews(),
      this.languageServers.shutdown(),
      this.httpMocks.shutdown(),
      this.composeServices.shutdown(),
    ]).finally(() => editorScansShutdown);
  }
  resetCherryPickPreview() {
    this.cherryPick.reset();
  }
  resetReplacementPreview() {
    this.replacements.resetPreview();
  }

  cancelComposeRequests() {
    this.composeServices.cancelAll();
  }
  resetHttpRequests() {
    this.http.cancelAll();
  }
  resetHttpMocks() {
    return this.httpMocks.stopAll();
  }
  async create(path: string, name: string, provider?: Provider) {
    if (this.turns.isClosing) throw Error("終了中です");
    const session = await this.registration.create(path, name, provider);
    this.notify(session.id);
    return session;
  }

  private origin(id: string) {
    const origin = forkOrigin(this.store, id);
    return origin ? { origin } : {};
  }
  private runningProgram(id: string) {
    return this.nodeRuns.runningProgram(id) ?? this.javaRuns.runningProgram(id);
  }

  private compose() {
    const delivery = new GitHubDelivery(this.store.db);
    const run = (...args: Parameters<typeof this.turns.api.run>) => {
      delivery.assertIdle(args[0]);
      if (this.workspace.committing(args[0]))
        throw Error("コミットを実行中です。");
      if (this.javaRuns.busy(args[0])) throw Error("Java を実行中です。");
      if (this.eslint.busy(args[0])) throw Error("ESLint を実行中です。");
      if (this.stylelint.busy(args[0])) throw Error("Stylelint を実行中です。");
      if (this.jshint.busy(args[0])) throw Error("JSHint を実行中です。");
      if (this.prettier.busy(args[0])) throw Error("Prettier を実行中です。");
      if (this.nodeRuns.busy(args[0])) throw Error("スクリプトを実行中です。");
      if (this.shfmt.busy(args[0])) throw Error("shfmt を実行中です。");
      if (this.reviewCoverage.busy(args[0]))
        throw Error("カバレッジを計測中です。");
      return this.turns.api.run(...args);
    };
    return {
      ...this.composeServices.api,
      plan: (op: Parameters<typeof plan>[2]) =>
        plan(
          this.store,
          {
            active: () => this.tasks.size,
            busy: (id) =>
              this.tasks.has(id) ||
              this.turns.isClosing ||
              this.turns.hasPendingOutcome(id),
            run: (id, prompt) =>
              run(id, prompt, [], undefined, [], {
                pinBefore: true,
              }),
          },
          op,
        ),
      ...candidateApi(this.store, {
        fork: (source, tree, name) =>
          this.registration.fork(source, tree, name),
        run: (id, prompt, tree) => run(id, prompt, [], undefined, [], tree),
        blocked: (id) =>
          this.turns.isClosing ||
          this.tasks.has(id) ||
          this.turns.hasPendingOutcome(id),
        notify: this.notify,
      }),
      ...this.workspace.api,
      ...this.gitHistory.api,
      ...this.replacements.api,
      ...this.eslint.api,
      ...this.stylelint.api,
      ...this.jshint.api,
      ...this.shellChecks.api,
      ...this.javaRuns.api,
      ...this.tomcatWars.api,
      ...this.quarkusDev.api,
      ...this.lombok.api,
      ...this.javaHttp.api,
      ...this.springKafka.api,
      ...this.fxml.api,
      ...this.jpa.api,
      ...this.javaStructure.api,
      ...this.javaCodePatterns.api,
      ...this.javaValueFlows.api,
      ...this.kotlin.api,
      ...this.kotlinPsi.api,
      ...this.jfr.api,
      ...this.kubernetes.api,
      ...this.prettier.api,
      ...this.shfmt.api,
      ...this.nodeRuns.api,
      ...this.languageServers.api,
      ...this.turns.api,
      ...this.reviewCoverage.api,
      ...comparisonApi(this.store, {
        fork: (source, tree, name) =>
          this.registration.fork(source, tree, name),
        run: (id, key, tree, moduleVersion, screenshot) =>
          run(
            id,
            "",
            [],
            key,
            [],
            screenshot ? { comparisonTree: tree, screenshot } : tree,
            moduleVersion,
          ),
        blocked: (id) =>
          this.turns.isClosing ||
          this.tasks.has(id) ||
          this.turns.hasPendingOutcome(id),
        notify: this.notify,
      }),
      ...confirmedTaskApi(
        this.store,
        this.gradleConfirmations,
        (id) => {
          delivery.assertIdle(id);
          return this.turns.requireIdleSession(id);
        },
        (id, key, startTree, moduleVersion, gradleSelection) =>
          run(id, "", [], key, [], startTree, moduleVersion, gradleSelection),
      ),
      run,
      submitPrompt: (id: string, prompt: string, submissionId: string) =>
        run(
          id,
          prompt,
          [],
          undefined,
          [],
          undefined,
          undefined,
          undefined,
          submissionId,
        ),
      promptAccepted: (id: string, submissionId: string) =>
        this.store.promptAccepted(id, submissionId),
      runKarmaTask: (id: string, key: string, moduleVersion?: string) =>
        run(
          id,
          "",
          [],
          key,
          [],
          { pinBefore: true, karma: true },
          moduleVersion,
        ),
      runModuleTask: (id: string, key: string, moduleVersion: string) =>
        run(id, "", [], key, [], { pinBefore: true }, moduleVersion),
      pendingSessions: () => this.registration.pending(),
      recoverSession: async (id: string) => {
        if (this.turns.isClosing) throw Error("終了中です");
        const session = await this.registration.recover(id);
        this.notify(id);
        return session;
      },
      forgetPendingSession: (id: string) => this.registration.forget(id),
      ...this.http.api,
      ...this.httpMocks.api,
      ...gitLabApi(this.store),
      ...githubApi(
        this.store,
        this.registration,
        delivery,
        this.notify,
        (id) =>
          this.turns.isClosing ||
          this.tasks.has(id) ||
          this.turns.hasPendingOutcome(id),
        () => this.turns.isClosing,
      ),
      runningPrograms: (): RunningProgram[] => {
        const runningPrograms: RunningProgram[] = [];
        for (const { id, name, cwd, archived } of this.store.list()) {
          if (archived) continue;
          const program = this.runningProgram(id);
          if (program)
            runningPrograms.push({
              ...program,
              sessionId: id,
              sessionName: name,
              worktree: cwd,
            });
        }
        return runningPrograms;
      },
      isRunningProgram: (sessionId: string, executionId: string) => {
        const program = this.runningProgram(sessionId);
        return (
          program?.executionId === executionId &&
          !this.store.get(sessionId).archived
        );
      },
      list: () => {
        const linked = links(this.store.db);
        return this.store.list().map((row) => {
          const session = { ...row, github: linked.get(row.id) };
          if (this.tasks.has(session.id))
            return session.state === "waiting"
              ? session
              : { ...session, state: "running" as const };
          return this.turns.hasUncommittedResult(session.id)
            ? { ...session, state: "failed" as const }
            : session;
        });
      },
      previewCherryPick: (session: string, selection: string, token: string) =>
        this.cherryPick.preview(session, selection, token),
      cancelCherryPick: (session: string, token: string) =>
        this.cherryPick.cancel(session, token),
      applyCherryPick: async (session: string, token: string) => {
        if (this.turns.isClosing) throw Error("終了中です");
        try {
          const result = await this.cherryPick.apply(session, token);
          if ("session" in result) this.notify(result.session.id);
          return result;
        } catch (error) {
          this.notify(session);
          throw error;
        }
      },
      forkSession: async (source: string, tree: string, name: string) => {
        if (this.turns.isClosing) throw Error("終了中です");
        const session = await this.registration.fork(source, tree, name);
        this.notify(session.id);
        return session;
      },
      forkHistory: (id: string, cursor?: number) =>
        forkHistory(this.store, id, cursor),
      springInitializrOptions,
      springProjectStatus: () => this.springProjects.view(),
      dismissSpringProjectResult: () => this.springProjects.dismiss(),
      createSpringProject: (request: SpringProjectRequest) => {
        if (this.turns.isClosing) throw Error("終了中です");
        return this.springProjects.create(request);
      },
      create: (path: string, name: string, provider?: Provider) =>
        this.create(path, name, provider),
      history: (after?: number) => this.store.history(after),
      usageHistory: (id: string, before?: number) =>
        usageHistory(this.store.db, id, before),
      initialDraftStored: (id: string) => {
        this.store.get(id);
        this.store.clearInitialDraft(id);
      },
      detail: (id: string, until?: number) => {
        const karmaRunIds = this.turns.retainedKarmaRunIds(id);
        return {
          ...this.store.initialDraft(id),
          ...currentUsage(this.store.db, id),
          ...(!this.tasks.has(id) &&
            this.turns.hasPendingOutcome(id) && { pendingOutcome: true }),
          ...this.origin(id),
          events: this.store.events(id, until),
          asks: this.tasks.get(id)?.asks ?? [],
          notes: this.store.notes(id),
          points: this.store.points(id),
          ...(karmaRunIds.length > 0 && { karmaRunIds }),
        };
      },
      rename: (id: string, name: string) => {
        if (!name.trim()) throw Error("名前を入力してください");
        this.store.rename(id, name.trim());
        this.notify(id);
      },
      archive: (id: string, value: boolean) => {
        delivery.assertIdle(id);
        if (this.workspace.committing(id))
          throw Error("コミットを実行中です。");
        if (
          this.tasks.has(id) ||
          this.eslint.busy(id) ||
          this.stylelint.busy(id) ||
          this.jshint.busy(id) ||
          this.javaRuns.busy(id) ||
          this.tomcatWars.busy(id) ||
          this.quarkusDev.busy(id) ||
          this.prettier.busy(id) ||
          this.shfmt.busy(id) ||
          this.nodeRuns.busy(id) ||
          this.reviewCoverage.busy(id)
        )
          throw Error("先に実行を停止してください");
        if (value && this.turns.hasPendingOutcome(id))
          throw Error("先に実行結果の保存を再試行してください。");
        this.nodeRuns.forgetApproval(id);
        this.javaRuns.forgetApproval(id);
        this.tomcatWars.forgetApproval(id);
        this.quarkusDev.forgetApproval(id);
        this.stylelint.forgetApproval(id);
        this.jshint.forgetApproval(id);
        this.shfmt.forgetApproval(id);
        this.store.archive(id, value);
        if (value) {
          this.turns.forgetKarmaResults(id);
          this.kubernetes.cancelSession(id);
          this.languageServers.retire(id);
          void this.httpMocks.stopSession(id);
        }
        this.notify(id);
      },
      note: (id: string, note: Comment) => {
        this.store.note(id, note);
        this.notify(id);
      },
      reanchor: async (
        id: string,
        noteId: string,
        previous: string,
        target: string,
        start: number,
      ) => {
        const movedId = await reanchorDraft(
          this.store,
          id,
          noteId,
          previous,
          target,
          start,
          () => this.tasks.has(id) || this.turns.hasPendingOutcome(id),
        );
        this.notify(id);
        return movedId;
      },
      discard: (id: string, key: string) => {
        if (this.tasks.has(id)) throw Error("実行中です");
        if (this.turns.hasPendingOutcome(id))
          throw Error("先に実行結果の保存を再試行してください。");
        this.store.discard(id, key);
        this.notify(id);
      },
    };
  }
}
export type Api = Service["api"];
