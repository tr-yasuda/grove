import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { deferred } from "./deferred.ts";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import * as helmRender from "../src/modules/helm/render.ts";
import * as helmResources from "../src/modules/helm/resources.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const chart = "deploy/Chart.yaml";
const template = "deploy/templates/settings.yaml";
const request = {
  chart,
  namespace: "preview",
  release: "review",
  values: [],
};

function configMap(value: string) {
  return `apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ .Release.Name }}-settings
  namespace: {{ .Release.Namespace }}
data:
  password: ${value}
`;
}

const largeConfigMap = `${configMap("test-marker")}{{- range $i := until 45000 }}
  fixture-{{ $i }}: "same-payload"
{{- end }}
`;

function hasHelm() {
  if (process.platform !== "linux") return false;
  try {
    execFileSync("helm", ["version", "--short"], { stdio: "ignore" });
    execFileSync("bwrap", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    if (process.env.GROVE_TEST_HELM === "1")
      throw Error("Helm と bubblewrap を PATH に入れてください。");
    return false;
  }
}

async function createChartSession(
  baseTemplate = configMap("base-test-secret"),
  prepare?: (repository: string) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-helm-review-test-"));
  const repository = join(scratch, "repo");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository, stdio: "ignore" });
  try {
    await mkdir(join(repository, "deploy", "templates"), { recursive: true });
    await writeFile(
      join(repository, chart),
      "apiVersion: v2\nname: sample\nversion: 0.1.0\n",
    );
    await writeFile(join(repository, template), baseTemplate);
    await writeFile(
      join(repository, "primary.yaml"),
      "password: primary-marker\n",
    );
    await writeFile(
      join(repository, "override.yaml"),
      "password: old-marker\n",
    );
    await prepare?.(repository);
    git("init", "-qb", "main");
    git("add", "-f", ".");
    git(...testGitIdentity, "commit", "-qm", "試験用チャート");
    const session = await service.api.create(repository, "チャートを比較");
    return {
      session,
      service,
      async close() {
        await service.shutdown();
        service.store.db.close();
        await rm(scratch, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
    throw error;
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.skipIf(!hasHelm())(
  "実 Git と Helm で開始時と保存後を比較し値を返さずに ConfigMap の変更を示す",
  async () => {
    const { session, service, close } = await createChartSession();
    try {
      await writeFile(
        join(session.cwd, template),
        configMap("workspace-test-secret"),
      );
      expect(
        await service.api.compareHelmChart(
          session.id,
          crypto.randomUUID(),
          request,
        ),
      ).toEqual({
        kind: "compared",
        resources: [
          {
            change: "changed",
            group: "",
            kind: "ConfigMap",
            namespace: "preview",
            name: "review-settings",
          },
        ],
      });
    } finally {
      await close();
    }
  },
);

it.skipIf(!hasHelm())(
  "同じ保存済み入力の再描画で生成値が変わると差分を確定しない",
  async () => {
    const { session, service, close } = await createChartSession();
    try {
      await writeFile(
        join(session.cwd, template),
        configMap("{{ randAlphaNum 24 | quote }}"),
      );
      expect(
        await service.api.compareHelmChart(
          session.id,
          crypto.randomUUID(),
          request,
        ),
      ).toEqual({ kind: "unstable", side: "workspace" });
    } finally {
      await close();
    }
  },
);

it.skipIf(!hasHelm())(
  "値ファイルを指定順に両方の版へ適用し、作業ツリーだけにある値ファイルでは比較を止める",
  async () => {
    const { session, service, close } = await createChartSession(
      configMap("{{ .Values.password | quote }}"),
    );
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: session.cwd, stdio: "ignore" });
      await writeFile(
        join(session.cwd, "override.yaml"),
        "password: current-marker",
      );
      git("add", "override.yaml");
      git(...testGitIdentity, "commit", "-qm", "現在の作業用コミット");
      const compare = (values: string[]) =>
        service.api.compareHelmChart(session.id, crypto.randomUUID(), {
          ...request,
          values,
        });

      expect(await compare(["primary.yaml", "override.yaml"])).toEqual({
        kind: "compared",
        resources: [
          {
            change: "changed",
            group: "",
            kind: "ConfigMap",
            namespace: "preview",
            name: "review-settings",
          },
        ],
      });
      // The session's saved base is still the first commit after HEAD moves.
      expect(await compare(["override.yaml", "primary.yaml"])).toEqual({
        kind: "compared",
        resources: [],
      });

      await writeFile(
        join(session.cwd, "only-current.yaml"),
        "password: ignores",
      );
      expect(await compare(["only-current.yaml"])).toEqual({
        kind: "valuesMissing",
        side: "base",
      });
      await rm(join(session.cwd, "override.yaml"));
      expect(await compare(["override.yaml"])).toEqual({
        kind: "valuesMissing",
        side: "workspace",
      });
    } finally {
      await close();
    }
  },
);

it.skipIf(!hasHelm())(
  "リンクを読み込まず、Helm の生エラーや不足依存の値を表示に渡さない",
  async () => {
    const { session, service, close } = await createChartSession();
    try {
      const compare = () =>
        service.api.compareHelmChart(session.id, crypto.randomUUID(), request);
      const target = join(session.cwd, "deploy", "outside.yaml");
      await symlink(join(session.repo, "override.yaml"), target);
      expect(await compare()).toEqual({
        kind: "unsafeInput",
        side: "workspace",
      });
      await rm(target);

      await writeFile(
        join(session.cwd, template),
        configMap('{{ fail "sensitive-render-message" }}'),
      );
      expect(await compare()).toEqual({
        kind: "renderFailed",
        side: "workspace",
      });

      await writeFile(
        join(session.cwd, chart),
        `apiVersion: v2
name: sample
version: 0.1.0
dependencies:
- name: missing-fixture
  version: 0.1.0
  repository: https://example.invalid/charts
`,
      );
      expect(await compare()).toEqual({
        kind: "missingDependencies",
        side: "workspace",
      });
    } finally {
      await close();
    }
  },
);

it.skipIf(!hasHelm())(
  "中止の対象を要求 ID で限定し、同じセッションで再試行する",
  async () => {
    const { session, service, close } = await createChartSession();
    try {
      const requestId = crypto.randomUUID();
      const completed = service.api.compareHelmChart(
        session.id,
        requestId,
        request,
      );
      await service.api.cancelHelmChartComparison(
        session.id,
        crypto.randomUUID(),
      );
      expect(
        await service.api.compareHelmChart(
          session.id,
          crypto.randomUUID(),
          request,
        ),
      ).toEqual({ kind: "busy" });
      await service.api.cancelHelmChartComparison(session.id, requestId);
      expect(await completed).toEqual({ kind: "cancelled" });
      expect(
        await service.api.compareHelmChart(
          session.id,
          crypto.randomUUID(),
          request,
        ),
      ).toEqual({ kind: "compared", resources: [] });
    } finally {
      await close();
    }
  },
);

it("信頼できる Helm を見つけられない場合に比較を実行しない", async () => {
  const { session, service, close } = await createChartSession();
  try {
    const originalPath = process.env.PATH;
    vi.stubEnv("PATH", session.cwd);
    expect(await helmRender.helmSandbox([session.cwd])).toBeUndefined();
    vi.stubEnv("PATH", originalPath);
    vi.spyOn(helmRender, "helmSandbox").mockResolvedValue(undefined);
    expect(
      await service.api.compareHelmChart(
        session.id,
        crypto.randomUUID(),
        request,
      ),
    ).toEqual({ kind: "unavailable" });
  } finally {
    await close();
  }
});

it.skipIf(!hasHelm())(
  "起動済みの隔離プロセスを停止し、出力上限を超えた描画を比較用に返さない",
  async () => {
    const sandbox = await helmRender.helmSandbox([]);
    if (!sandbox) throw Error("Helm の隔離を準備できません。");
    const chartInputs = (source: string) => [
      {
        path: "/input/chart/Chart.yaml",
        bytes: Buffer.from("apiVersion: v2\nname: sample\nversion: 0.1.0\n"),
      },
      { path: "/input/chart/templates/data.yaml", bytes: Buffer.from(source) },
    ];
    const controller = new AbortController();
    const running = helmRender.renderHelm(
      sandbox,
      chartInputs(configMap('{{ repeat 10000000 "x" | quote }}')),
      request,
      controller.signal,
    );
    controller.abort();
    expect(await running).toEqual({ kind: "cancelled" });
    expect(
      await helmRender.renderHelm(sandbox, [], request, controller.signal),
    ).toEqual({
      kind: "cancelled",
    });
    expect(
      await helmRender.renderHelm(
        { ...sandbox, bubblewrap: "/missing-grove-test-fixture-bwrap" },
        chartInputs(configMap("safe-test-fixture")),
        request,
        new AbortController().signal,
      ),
    ).toEqual({ kind: "unavailable" });
    expect(
      await helmRender.renderHelm(
        sandbox,
        chartInputs(configMap('{{ repeat 10000000 "x" | quote }}')),
        request,
        new AbortController().signal,
      ),
    ).toEqual({ kind: "limited" });
    expect(
      await helmRender.renderHelm(
        sandbox,
        chartInputs(configMap("safe-test-fixture")),
        request,
        new AbortController().signal,
      ),
    ).toMatchObject({ kind: "rendered" });
  },
  15_000,
);

it.skipIf(!hasHelm())(
  "Chart.yaml が欠けた版と、識別情報が重複する描画を区別する",
  async () => {
    const { session, service, close } = await createChartSession();
    try {
      const compare = (chartPath = chart) =>
        service.api.compareHelmChart(session.id, crypto.randomUUID(), {
          ...request,
          chart: chartPath,
        });
      expect(await compare("unknown/Chart.yaml")).toEqual({
        kind: "chartMissing",
        side: "base",
      });
      const target = join(session.cwd, chart);
      await rm(target);
      expect(await compare()).toEqual({
        kind: "chartMissing",
        side: "workspace",
      });
      await writeFile(target, "apiVersion: v2\nname: sample\nversion: 0.1.0\n");
      const resource = configMap("identical-identity");
      await writeFile(
        join(session.cwd, template),
        `${resource}---\n${resource}`,
      );
      expect(await compare()).toEqual({
        kind: "duplicateResource",
        side: "workspace",
      });
      await writeFile(
        join(session.cwd, template),
        resource.replace("name:", "generateName:"),
      );
      expect(await compare()).toEqual({
        kind: "invalidManifest",
        side: "workspace",
      });
    } finally {
      await close();
    }
  },
);

it.skipIf(!hasHelm())(
  "入力ファイルが上限を超えた場合は一部のファイルで比較しない",
  async () => {
    const { session, service, close } = await createChartSession();
    try {
      const assets = join(session.cwd, "deploy", "assets");
      await mkdir(assets);
      for (let index = 0; index < 257; index++)
        await writeFile(join(assets, `file-${index}`), "fixture");
      expect(
        await service.api.compareHelmChart(
          session.id,
          crypto.randomUUID(),
          request,
        ),
      ).toEqual({ kind: "limited" });
    } finally {
      await close();
    }
  },
);

it.skipIf(!hasHelm())(
  "同じ作業ツリーへの保存と比較を受付順に実行する",
  async () => {
    const { session, service, close } = await createChartSession();
    try {
      const compare = () =>
        service.api.compareHelmChart(session.id, crypto.randomUUID(), request);
      const beforeSave = compare();
      const save = withWorktreeLock(session.cwd, () =>
        writeFile(join(session.cwd, template), configMap("saved-test-change")),
      );
      expect(await beforeSave).toEqual({ kind: "compared", resources: [] });
      await save;
      expect(await compare()).toMatchObject({
        kind: "compared",
        resources: [{ change: "changed", name: "review-settings" }],
      });
    } finally {
      await close();
    }
  },
);

it.skipIf(!hasHelm())(
  "Helm が除外するディレクトリーを両方の版で採取・出力上限に数えない",
  async () => {
    const { session, service, close } = await createChartSession(
      undefined,
      async (repository) => {
        const cache = join(repository, "deploy", ".cache");
        await mkdir(cache);
        await writeFile(join(repository, "deploy", ".helmignore"), ".cache/\n");
        for (let index = 0; index < 257; index++)
          await writeFile(join(cache, `file-${index}`), "fixture");
        await symlink(
          join(repository, "override.yaml"),
          join(cache, "outside"),
        );
      },
    );
    try {
      await writeFile(
        join(session.cwd, "deploy", ".cache", "new-file"),
        "fixture",
      );
      expect(
        await service.api.compareHelmChart(
          session.id,
          crypto.randomUUID(),
          request,
        ),
      ).toEqual({ kind: "compared", resources: [] });
    } finally {
      await close();
    }
  },
);

it.skipIf(!hasHelm())(
  "大きい Helm 出力を比較してもサービスのスレッドで YAML を解析しない",
  async () => {
    const { session, service, close } = await createChartSession();
    try {
      const parserInService = vi.spyOn(helmResources, "helmResources");
      await writeFile(join(session.cwd, template), largeConfigMap);
      expect(
        await service.api.compareHelmChart(
          session.id,
          crypto.randomUUID(),
          request,
        ),
      ).toEqual({
        kind: "compared",
        resources: [
          {
            change: "changed",
            group: "",
            kind: "ConfigMap",
            namespace: "preview",
            name: "review-settings",
          },
        ],
      });
      expect(parserInService.mock.calls.length).toBe(0);
    } finally {
      await close();
    }
  },
  15_000,
);

it.skipIf(!hasHelm())(
  "重いマニフェストの解析中も別ファイルを読めて、中止するとワーカーが終了する",
  async () => {
    const { session, service, close } = await createChartSession();
    try {
      await writeFile(join(session.cwd, template), largeConfigMap);
      const workerReady = deferred<Worker>();
      const emit = Worker.prototype.emit;
      vi.spyOn(Worker.prototype, "emit").mockImplementation(function (
        this: Worker,
        event,
        ...args
      ) {
        if (event === "online") workerReady.resolve(this);
        return emit.call(this, event, ...args);
      });
      const requestId = crypto.randomUUID();
      let settled = false;
      const comparison = service.api
        .compareHelmChart(session.id, requestId, request)
        .finally(() => {
          settled = true;
        });
      const worker = await workerReady.promise;
      const stopped = once(worker, "exit");
      expect(await service.api.read(session.id, "primary.yaml")).toBe(
        "password: primary-marker\n",
      );
      expect(settled).toBe(false);
      await service.api.cancelHelmChartComparison(session.id, requestId);
      expect(await comparison).toEqual({ kind: "cancelled" });
      await stopped;
      await writeFile(join(session.cwd, template), configMap("after-stop"));
      expect(
        await service.api.compareHelmChart(
          session.id,
          crypto.randomUUID(),
          request,
        ),
      ).toMatchObject({
        kind: "compared",
        resources: [{ name: "review-settings" }],
      });
    } finally {
      await close();
    }
  },
  15_000,
);

it.skipIf(!hasHelm())(
  "所有権の確認後に同じコミットを持つ別 checkout に入れ替わった場合は描画しない",
  async () => {
    const { session, service, close } = await createChartSession();
    const replacement = await mkdtemp(
      join(dirname(session.cwd), "helm-replacement-"),
    );
    const foreign = join(replacement, "other-repository");
    const parked = join(replacement, "owned-worktree");
    let ownedMoved = false;
    let foreignMoved = false;
    try {
      execFileSync("git", ["clone", "--local", "-q", session.repo, foreign], {
        stdio: "ignore",
      });
      await writeFile(join(foreign, template), configMap("foreign-fixture"));
      const lookup = helmRender.helmSandbox;
      vi.spyOn(helmRender, "helmSandbox").mockImplementationOnce(
        async (excluded) => {
          const sandbox = await lookup(excluded);
          await rename(session.cwd, parked);
          ownedMoved = true;
          await rename(foreign, session.cwd);
          foreignMoved = true;
          return sandbox;
        },
      );
      const rendered = vi.spyOn(helmRender, "renderHelm");
      expect(
        await service.api.compareHelmChart(
          session.id,
          crypto.randomUUID(),
          request,
        ),
      ).toEqual({ kind: "inputsChanged", side: "workspace" });
      expect(rendered).not.toHaveBeenCalled();
    } finally {
      if (foreignMoved) await rename(session.cwd, foreign);
      if (ownedMoved) await rename(parked, session.cwd);
      await close();
    }
  },
);
