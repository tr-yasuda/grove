import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { FxmlInspections } from "../src/modules/java/fxml/api.ts";
import * as controllerSources from "../src/modules/java/fxml/controllerSources.ts";
import { deferred } from "./deferred.ts";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const javaPath = "src/main/java/example/OrderController.java";
const fxmlPath = "src/main/resources/order.fxml";
const controllerSource = `package example;
import javafx.event.ActionEvent;
import javafx.fxml.FXML;

public class OrderController {
    @FXML private void save(ActionEvent event) {}
}
`;
const fxmlSource = `<?xml version="1.0"?>
<?import javafx.scene.layout.Pane?>
<Pane xmlns:fx="http://javafx.com/fxml/1" fx:controller="example.OrderController">
  <!-- <Button onAction="#comment"/> -->
  <Button fx:id="orderButton" onAction="#save"/>
</Pane>
`;

async function withCheckout(
  run: (service: Service, session: string, cwd: string) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-fxml-"));
  const repository = join(scratch, "repo");
  const previousWorktrees = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    for (const [path, source] of [
      [javaPath, controllerSource],
      [fxmlPath, fxmlSource],
      [
        "other/example/OrderController.java",
        "package archive; public class OrderController {}",
      ],
    ]) {
      await mkdir(dirname(join(repository, path)), { recursive: true });
      await writeFile(join(repository, path), source);
    }
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.create(repository, "FXML");
    await run(service, session.id, session.cwd);
  } finally {
    await service.shutdown();
    if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previousWorktrees;
    await rm(scratch, { recursive: true, force: true });
  }
}

it.skipIf(!jdkCompilerAvailable())(
  "編集中の FXML に書いた onAction から対象クラスの @FXML 宣言を特定する",
  { timeout: 20_000 },
  async () => {
    await withCheckout(async (service, session) => {
      const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
        ...service.api,
        choose: async () => undefined,
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
      };
      const inspect = (source: string) =>
        dispatchDesktopRequest(handlers, "fxmlReferences", [
          session,
          fxmlPath,
          crypto.randomUUID(),
          source,
        ]);
      const version = fileTextVersion(controllerSource);
      const draft = fxmlSource.replace(
        'fx:id="orderButton"',
        'fx:id="draftButton"',
      );
      const sourceFile = { path: fxmlPath, version: fileTextVersion(draft) };
      const fxmlScope = {
        controller: "example.OrderController",
        version: expect.stringMatching(/^[a-f0-9]{64}$/),
      };
      expect(await inspect(draft)).toEqual({
        kind: "references",
        controller: "example.OrderController",
        location: {
          session,
          path: javaPath,
          version,
          line: 5,
          column: 1,
          sourceFile,
          fxmlScope,
        },
        actions: [
          {
            element: "Button",
            id: "draftButton",
            name: "save",
            kind: "found",
            location: {
              session,
              path: javaPath,
              version,
              line: 6,
              column: 5,
              sourceFile,
              fxmlScope,
            },
          },
        ],
      });
      expect(await service.api.read(session, fxmlPath)).toBe(fxmlSource);
      const location = {
        session,
        path: javaPath,
        version,
        line: 6,
        column: 5,
        sourceFile,
      };
      expect(await service.api.readWorktreeLocation(location)).toBeUndefined();
      expect(
        await service.api.readWorktreeLocation({
          ...location,
          sourceFile: { path: fxmlPath, version: fileTextVersion(fxmlSource) },
        }),
      ).toEqual({ content: controllerSource });
    });
  },
);

it.skipIf(!jdkCompilerAvailable())(
  "同名の Java 型やメソッドに移動せず、対応する参照を特定できない理由を返す",
  { timeout: 30_000 },
  async () => {
    await withCheckout(async (service, session, cwd) => {
      const inspect = (source = fxmlSource) =>
        service.api.fxmlReferences(
          session,
          fxmlPath,
          crypto.randomUUID(),
          source,
        );
      const targets = fxmlSource.replace(
        '<Button fx:id="orderButton" onAction="#save"/>',
        `
  <Button onAction="#save"/>
  <Button onAction="#unresolved"/>
  <Button onAction="#hidden"/>
  <Button onAction="#missing"/>
  <Button onAction="#nativeCallback"/>
`,
      );
      await writeFile(
        join(cwd, javaPath),
        controllerSource.replace(
          "    @FXML private void save(ActionEvent event) {}",
          `    @FXML private void save(ActionEvent event) {}
    public void save(javafx.event.Event alternate) {}
    public void unresolved(OtherEvent event) {}
    private void hidden() {}
    public static void missing() {}
    public native void nativeCallback();
    public void missing(int ignored) {}`,
        ),
      );
      const references = await inspect(targets);
      expect(references.kind).toBe("references");
      if (references.kind !== "references")
        throw Error("コントローラーが見つかりませんでした。");
      expect(references.actions).toEqual([
        { element: "Button", id: null, name: "save", kind: "ambiguous" },
        { element: "Button", id: null, name: "unresolved", kind: "unresolved" },
        { element: "Button", id: null, name: "hidden", kind: "missing" },
        { element: "Button", id: null, name: "missing", kind: "missing" },
        {
          element: "Button",
          id: null,
          name: "nativeCallback",
          kind: "missing",
        },
      ]);

      await writeFile(
        join(cwd, javaPath),
        controllerSource.replace(
          "    @FXML private void save(ActionEvent event) {}",
          `    static class ActionEvent {}
    @interface FXML {}
    public void save(ActionEvent event) {}
    @FXML private void customOnly() {}`,
        ),
      );
      const shadowed = await inspect(
        fxmlSource.replace(
          "</Pane>",
          '<Button onAction="#customOnly"/></Pane>',
        ),
      );
      expect(shadowed.kind).toBe("references");
      if (shadowed.kind !== "references")
        throw Error("コントローラーが見つかりませんでした。");
      expect(shadowed.actions).toEqual([
        {
          element: "Button",
          id: "orderButton",
          name: "save",
          kind: "unresolved",
        },
        { element: "Button", id: null, name: "customOnly", kind: "unresolved" },
      ]);

      await writeFile(
        join(cwd, javaPath),
        controllerSource.replace(
          "OrderController {",
          "OrderController extends Base {\n    public void fallback() {}",
        ) +
          "\nclass Base { @FXML public void inherited(ActionEvent event) {} @FXML public void fallback(ActionEvent event) {} }\n",
      );
      const inherited = await inspect(
        fxmlSource.replace(
          "</Pane>",
          '<Button onAction="#inherited"/><Button onAction="#fallback"/></Pane>',
        ),
      );
      expect(inherited.kind).toBe("references");
      if (inherited.kind !== "references")
        throw Error("コントローラーが見つかりませんでした。");
      expect(inherited.actions).toEqual([
        {
          element: "Button",
          id: "orderButton",
          name: "save",
          kind: "unresolved",
        },
        { element: "Button", id: null, name: "inherited", kind: "unresolved" },
        { element: "Button", id: null, name: "fallback", kind: "unresolved" },
      ]);

      await writeFile(
        join(cwd, javaPath),
        controllerSource
          .replace("OrderController {", "OrderController extends Base {")
          .replace(
            "@FXML private void save(ActionEvent event)",
            "@javafx.fxml.FXML private void save(javafx.event.ActionEvent event)",
          ) + "\nclass Base { public void save() {} }\n",
      );
      const direct = await inspect();
      expect(direct.kind).toBe("references");
      if (direct.kind !== "references")
        throw Error("コントローラーが見つかりませんでした。");
      expect(direct.actions).toEqual([
        {
          element: "Button",
          id: "orderButton",
          name: "save",
          kind: "found",
          location: { ...direct.location, line: 6, column: 5 },
        },
      ]);
      const stale = direct.location;
      expect(await service.api.readWorktreeLocation(stale)).toBeDefined();
      const duplicatePath = join(cwd, "backup/example/OrderController.java");
      await mkdir(dirname(duplicatePath), { recursive: true });
      await writeFile(
        duplicatePath,
        "package example; public class OrderController {}",
      );
      expect(await inspect()).toEqual({
        kind: "ambiguous",
        controller: "example.OrderController",
      });
      expect(await service.api.readWorktreeLocation(stale)).toBeUndefined();

      await writeFile(
        duplicatePath,
        "package example; public class OrderController {",
      );
      expect(await inspect()).toEqual({ kind: "incomplete" });
      expect(
        await inspect(
          fxmlSource.replace("example.OrderController", "example.Absent"),
        ),
      ).toEqual({
        kind: "missing",
        controller: "example.Absent",
      });
    });
  },
);

it.skipIf(!jdkCompilerAvailable())(
  "別ファイルの同じパッケージにある javafx 型で JavaFX の型名が隠れる場合は移動しない",
  { timeout: 20_000 },
  async () => {
    await withCheckout(async (service, session, cwd) => {
      const inspect = () =>
        service.api.fxmlReferences(
          session,
          fxmlPath,
          crypto.randomUUID(),
          fxmlSource,
        );
      await writeFile(
        join(cwd, javaPath),
        controllerSource.replace(
          "    @FXML private void save(ActionEvent event) {}",
          `    @FXML private void save(javafx.event.ActionEvent event) {}
    public void save() {}`,
        ),
      );
      const canonical = await inspect();
      if (canonical.kind !== "references")
        throw Error("コントローラーが見つかりませんでした。");
      expect(canonical.actions).toEqual([
        {
          element: "Button",
          id: "orderButton",
          name: "save",
          kind: "found",
          location: { ...canonical.location, line: 6, column: 5 },
        },
      ]);

      await writeFile(
        join(cwd, "src/main/java/example/javafx.java"),
        `package example;
class javafx { static class event { static class ActionEvent {} } }`,
      );
      const shadowed = await inspect();
      if (shadowed.kind !== "references")
        throw Error("コントローラーが見つかりませんでした。");
      expect(shadowed.actions).toEqual([
        {
          element: "Button",
          id: "orderButton",
          name: "save",
          kind: "unresolved",
        },
      ]);
      expect(
        await service.api.readWorktreeLocation(canonical.location),
      ).toBeUndefined();
    });
  },
);

it("保留中の解析を同じセッションと要求 ID で取り消す", async () => {
  await withCheckout(async (service, session) => {
    const externalCancellation = crypto.randomUUID();
    const plainDocument = service.api.fxmlReferences(
      session,
      fxmlPath,
      externalCancellation,
      "<Pane/>",
    );
    service.api.cancelFxmlReferences("別のセッション", externalCancellation);
    expect(await plainDocument).toEqual({ kind: "noController" });

    const request = crypto.randomUUID();
    const pending = service.api.fxmlReferences(
      session,
      fxmlPath,
      request,
      fxmlSource,
    );
    expect(
      await service.api.fxmlReferences(session, fxmlPath, request, fxmlSource),
    ).toEqual({ kind: "busy" });
    service.api.cancelFxmlReferences("別のセッション", request);
    expect(
      await service.api.fxmlReferences(session, fxmlPath, request, fxmlSource),
    ).toEqual({ kind: "busy" });
    service.api.cancelFxmlReferences(session, request);
    expect(await pending).toEqual({ kind: "cancelled" });
  });
});

it.skipIf(!jdkCompilerAvailable())(
  "Java の候補集合の照合中に変わった FXML からは移動しない",
  { timeout: 20_000 },
  async () => {
    await withCheckout(async (service, session, cwd) => {
      const result = await service.api.fxmlReferences(
        session,
        fxmlPath,
        crypto.randomUUID(),
        fxmlSource,
      );
      if (result.kind !== "references")
        throw Error("コントローラーが見つかりませんでした。");
      const scanning = deferred<void>();
      const resume = deferred<void>();
      const matches = controllerSources.matchesFxmlControllerSources;
      const spy = vi
        .spyOn(controllerSources, "matchesFxmlControllerSources")
        .mockImplementationOnce(async (...args) => {
          const matched = await matches(...args);
          scanning.resolve();
          await resume.promise;
          return matched;
        });
      const pending = service.api.readWorktreeLocation(result.location);
      try {
        await scanning.promise;
        await writeFile(
          join(cwd, fxmlPath),
          fxmlSource.replace("#save", "#changed"),
        );
      } finally {
        resume.resolve();
        spy.mockRestore();
      }
      expect(await pending).toBeUndefined();
    });
  },
);

it("Grove の終了時に処理中の FXML 検索を取り消してから終了する", async () => {
  await withCheckout(async (service, session) => {
    const inspections = new FxmlInspections(service.store);
    const pending = inspections.api.fxmlReferences(
      session,
      fxmlPath,
      crypto.randomUUID(),
      fxmlSource,
    );
    await inspections.shutdown();
    expect(await pending).toEqual({ kind: "cancelled" });
    expect(
      await inspections.api.fxmlReferences(
        session,
        fxmlPath,
        crypto.randomUUID(),
        fxmlSource,
      ),
    ).toEqual({ kind: "cancelled" });
  });
});

it.skipIf(process.platform === "win32")(
  "候補の Java がリンクで、編集中の FXML が削除されても参照先を返さない",
  async () => {
    await withCheckout(async (service, session, cwd) => {
      const inspect = () =>
        service.api.fxmlReferences(
          session,
          fxmlPath,
          crypto.randomUUID(),
          fxmlSource,
        );
      const link = join(cwd, "src/main/java/example/LinkedController.java");
      await symlink("OrderController.java", link);
      expect(await inspect()).toEqual({ kind: "incomplete" });
      await rm(link);
      await rm(join(cwd, fxmlPath));
      await expect(inspect()).rejects.toMatchObject({ code: "ENOENT" });
    });
  },
);
