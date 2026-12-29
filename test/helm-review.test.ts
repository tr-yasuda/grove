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
import { setImmediate, setTimeout } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import * as helmRender from "../src/modules/helm/render.ts";
import * as helmResources from "../src/modules/helm/resources.ts";
import * as helmReview from "../src/modules/helm/review.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const chart = "deploy/Chart.yaml";
const template = "deploy/templates/settings.yaml";
const sandboxTemplate = "/input/chart/templates/settings.yaml";
const EXECUTABLE_PROBE_TIMEOUT_MS = 2_000;
const CONCURRENT_READ_TIMEOUT_MS = 2_000;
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

function renderedConfigMap(value: string) {
  return configMap(value)
    .replace("{{ .Release.Name }}", "review")
    .replace("{{ .Release.Namespace }}", "preview");
}

function largeConfigMap(useRenderFixture: boolean) {
  if (!useRenderFixture) {
    return `${configMap("test-marker")}{{- range $i := until 45000 }}
  fixture-{{ $i }}: "same-payload"
{{- end }}
`;
  }
  return (
    renderedConfigMap("test-marker") +
    Array.from(
      { length: 45_000 },
      (_, index) => `  fixture-${index}: "same-payload"
`,
    ).join("")
  );
}

function hasHelm() {
  if (process.platform !== "linux") return false;
  try {
    const options = {
      stdio: "ignore",
      timeout: EXECUTABLE_PROBE_TIMEOUT_MS,
      killSignal: "SIGKILL",
    } as const;
    execFileSync("helm", ["version", "--short"], options);
    execFileSync("bwrap", ["--version"], options);
    return true;
  } catch {
    if (process.env.GROVE_TEST_HELM === "1")
      throw Error(
        "Helm と bubblewrap のバージョンを確認できません。PATH と実行環境を確認してください。",
      );
    return false;
  }
}

const hasRealHelm = hasHelm();

const sandboxFixture = { helm: "/fixture/helm", bubblewrap: "/fixture/bwrap" };

function stubSandboxLookup() {
  return vi.spyOn(helmRender, "helmSandbox").mockResolvedValue(sandboxFixture);
}

// The fixture stores rendered YAML as a template so the real snapshot controls the renderer's reply.
function stubRendererWithManifestFromSnapshot() {
  stubSandboxLookup();
  return vi
    .spyOn(helmRender, "renderHelm")
    .mockImplementation(async (_, files) => {
      const input = files.find(({ path }) => path === sandboxTemplate);
      if (!input) throw Error("試験用マニフェストがありません。");
      return { kind: "rendered", manifest: input.bytes };
    });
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

it.skipIf(!hasRealHelm)(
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

it.skipIf(!hasRealHelm)(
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

it.skipIf(!hasRealHelm)(
  "値ファイルを指定順にセッション開始時と作業ツリーの両方へ適用する",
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
    } finally {
      await close();
    }
  },
);

it.skipIf(!hasRealHelm)(
  "Helm の生エラーや不足依存の値を表示に渡さない",
  async () => {
    const { session, service, close } = await createChartSession();
    try {
      const compare = () =>
        service.api.compareHelmChart(session.id, crypto.randomUUID(), request);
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

it.skipIf(!hasRealHelm)(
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

it.skipIf(!hasRealHelm)(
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

it.skipIf(!hasRealHelm)(
  "識別情報が重複する描画とリソース名がない描画を区別する",
  async () => {
    const { session, service, close } = await createChartSession();
    try {
      const compare = () =>
        service.api.compareHelmChart(session.id, crypto.randomUUID(), request);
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

it.each([
  {
    name: "開始コミットに Chart.yaml がない",
    configure: async () => ({ ...request, chart: "unknown/Chart.yaml" }),
    result: { kind: "chartMissing", side: "base" },
  },
  {
    name: "作業ツリーに Chart.yaml がない",
    configure: async (cwd: string) => {
      await rm(join(cwd, chart));
      return request;
    },
    result: { kind: "chartMissing", side: "workspace" },
  },
  {
    name: "指定した値ファイルが作業ツリーにしかない",
    configure: async (cwd: string) => {
      await writeFile(join(cwd, "only-current.yaml"), "password: fixture");
      return { ...request, values: ["only-current.yaml"] };
    },
    result: { kind: "valuesMissing", side: "base" },
  },
  {
    name: "指定した値ファイルが開始コミットにしかない",
    configure: async (cwd: string) => {
      await rm(join(cwd, "override.yaml"));
      return { ...request, values: ["override.yaml"] };
    },
    result: { kind: "valuesMissing", side: "workspace" },
  },
  {
    name: "作業ツリーのチャートにリンクがある",
    configure: async (cwd: string, repo: string) => {
      await symlink(
        join(repo, "override.yaml"),
        join(cwd, "deploy", "outside.yaml"),
      );
      return request;
    },
    result: { kind: "unsafeInput", side: "workspace" },
  },
  {
    name: "作業ツリーのチャートのファイル数が上限を超える",
    configure: async (cwd: string) => {
      const assets = join(cwd, "deploy", "assets");
      await mkdir(assets);
      for (let index = 0; index < 257; index++)
        await writeFile(join(assets, `file-${index}`), "fixture");
      return request;
    },
    result: { kind: "limited" },
  },
])("$name 場合は描画せず比較を止める", async ({ configure, result }) => {
  const { session, service, close } = await createChartSession();
  try {
    const input = await configure(session.cwd, session.repo);
    stubSandboxLookup();
    const render = vi.spyOn(helmRender, "renderHelm");
    expect(
      await service.api.compareHelmChart(
        session.id,
        crypto.randomUUID(),
        input,
      ),
    ).toEqual(result);
    expect(render).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

it("同じ作業ツリーへの保存と比較を受付順に実行する", async () => {
  const { session, service, close } = await createChartSession(
    renderedConfigMap("base-test-secret"),
  );
  try {
    stubRendererWithManifestFromSnapshot();
    const compare = () =>
      service.api.compareHelmChart(session.id, crypto.randomUUID(), request);
    const beforeSave = compare();
    const save = withWorktreeLock(session.cwd, () =>
      writeFile(
        join(session.cwd, template),
        renderedConfigMap("saved-test-change"),
      ),
    );
    expect(await beforeSave).toEqual({ kind: "compared", resources: [] });
    await save;
    expect(await compare()).toEqual({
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
});

it("描画中に別ファイルを読み込めて、終了時は描画の終了を待つ", async () => {
  const helmStopped = vi.fn();
  const createReview = helmReview.helmReviewApi;
  vi.spyOn(helmReview, "helmReviewApi").mockImplementation((...args) => {
    const review = createReview(...args);
    return {
      ...review,
      async shutdown() {
        await review.shutdown();
        helmStopped();
      },
    };
  });
  const { session, service, close } = await createChartSession();
  const renderStarted = deferred<AbortSignal>();
  const readDeadline = new AbortController();
  let reading: Promise<string> | undefined;
  const renderFinished = deferred<{ kind: "cancelled" }>();
  try {
    stubSandboxLookup();
    vi.spyOn(helmRender, "renderHelm").mockImplementation(
      async (_, _files, _request, signal) => {
        renderStarted.resolve(signal);
        return renderFinished.promise;
      },
    );
    const compare = () =>
      service.api.compareHelmChart(session.id, crypto.randomUUID(), request);
    const pending = compare();
    const signal = await Promise.race([
      renderStarted.promise,
      pending.then(({ kind }) => {
        throw Error(`描画の開始前に比較が終了しました (${kind})。`);
      }),
    ]);
    reading = service.api.read(session.id, "primary.yaml");
    const content = await Promise.race([
      reading,
      setTimeout(CONCURRENT_READ_TIMEOUT_MS, undefined, {
        signal: readDeadline.signal,
        ref: false,
      }).then(() => {
        throw Error("描画の完了を待たずにファイルを読み込めませんでした。");
      }),
    ]);
    readDeadline.abort();
    expect(content).toBe("password: primary-marker\n");

    const serviceStopped = vi.fn();
    const shutdown = service.shutdown().then(serviceStopped);
    expect(signal.aborted).toBe(true);
    expect(await compare()).toEqual({ kind: "unavailable" });
    await setImmediate();
    expect(helmStopped).not.toHaveBeenCalled();
    expect(serviceStopped).not.toHaveBeenCalled();

    renderFinished.resolve({ kind: "cancelled" });
    await shutdown;
    expect(helmStopped).toHaveBeenCalledOnce();
    expect(serviceStopped).toHaveBeenCalledOnce();
    expect(await pending).toEqual({ kind: "cancelled" });
  } finally {
    readDeadline.abort();
    renderFinished.resolve({ kind: "cancelled" });
    if (reading) await Promise.allSettled([reading]);
    await close();
  }
});

describe.each([
  { renderer: "描画済みマニフェストを使う", useRenderFixture: true },
  { renderer: "実 Helm で描画する", useRenderFixture: false },
])("$renderer", ({ useRenderFixture }) => {
  const makeConfigMap = useRenderFixture ? renderedConfigMap : configMap;
  it.skipIf(!useRenderFixture && !hasRealHelm)(
    "Helm が除外するディレクトリーを両方の版で採取・出力上限に数えない",
    async () => {
      const { session, service, close } = await createChartSession(
        makeConfigMap("base-test-secret"),
        async (repository) => {
          const cache = join(repository, "deploy", ".cache");
          await mkdir(cache);
          await writeFile(
            join(repository, "deploy", ".helmignore"),
            ".cache/\n",
          );
          for (let index = 0; index < 257; index++)
            await writeFile(join(cache, `file-${index}`), "fixture");
          await symlink(
            join(repository, "override.yaml"),
            join(cache, "outside"),
          );
        },
      );
      try {
        const render = useRenderFixture
          ? stubRendererWithManifestFromSnapshot()
          : vi.spyOn(helmRender, "renderHelm");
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
        expect(render).toHaveBeenCalledTimes(4);
        for (const [, files] of render.mock.calls) {
          expect(files.map(({ path }) => path).sort()).toEqual([
            "/input/chart/.helmignore",
            "/input/chart/Chart.yaml",
            sandboxTemplate,
          ]);
        }
      } finally {
        await close();
      }
    },
  );

  it.skipIf(!useRenderFixture && !hasRealHelm)(
    "大きい Helm 出力を比較してもサービスのスレッドで YAML を解析しない",
    async () => {
      const { session, service, close } = await createChartSession(
        makeConfigMap("base-test-secret"),
      );
      try {
        if (useRenderFixture) stubRendererWithManifestFromSnapshot();
        const parserInService = vi.spyOn(helmResources, "helmResources");
        await writeFile(
          join(session.cwd, template),
          largeConfigMap(useRenderFixture),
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
        expect(parserInService.mock.calls.length).toBe(0);
      } finally {
        await close();
      }
    },
    15_000,
  );

  it.skipIf(!useRenderFixture && !hasRealHelm)(
    "重いマニフェストの比較を中止するとワーカーが終了し、再試行できる",
    async () => {
      const { session, service, close } = await createChartSession(
        makeConfigMap("base-test-secret"),
      );
      try {
        if (useRenderFixture) stubRendererWithManifestFromSnapshot();
        await writeFile(
          join(session.cwd, template),
          largeConfigMap(useRenderFixture),
        );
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
        const comparison = service.api.compareHelmChart(
          session.id,
          requestId,
          request,
        );
        const worker = await Promise.race([
          workerReady.promise,
          comparison.then(({ kind }) => {
            throw Error(`ワーカーの起動前に比較が終了しました (${kind})。`);
          }),
        ]);
        const stopped = vi.fn();
        worker.once("exit", stopped);
        const terminate = vi.spyOn(worker, "terminate");
        await service.api.cancelHelmChartComparison(session.id, requestId);
        expect(await comparison).toEqual({ kind: "cancelled" });
        expect(terminate).toHaveBeenCalledOnce();
        expect(stopped).toHaveBeenCalledOnce();
        await writeFile(
          join(session.cwd, template),
          makeConfigMap("after-stop"),
        );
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
});

it("所有権の確認後に同じコミットを持つ別 checkout に入れ替わった場合は描画しない", async () => {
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
    stubSandboxLookup().mockImplementationOnce(async () => {
      await rename(session.cwd, parked);
      ownedMoved = true;
      await rename(foreign, session.cwd);
      foreignMoved = true;
      return sandboxFixture;
    });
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
});
