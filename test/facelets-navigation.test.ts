import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";
import {
  checkoutBeanPath,
  checkoutBeanSource,
  checkoutViewPath,
  checkoutViewSource,
} from "./fixtures/facelets.ts";

async function withCheckout(
  run: (service: Service, session: string, cwd: string) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-facelets-"));
  const repository = join(scratch, "repo");
  const previousWorktrees = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    for (const [path, source] of [
      [checkoutBeanPath, checkoutBeanSource],
      [checkoutViewPath, checkoutViewSource],
      ["other/src/main/java/orders/Checkout.java", checkoutBeanSource],
    ]) {
      await mkdir(dirname(join(repository, path)), { recursive: true });
      await writeFile(join(repository, path), source);
    }
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.create(repository, "注文画面");
    await run(service, session.id, session.cwd);
  } finally {
    await service.shutdown();
    if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previousWorktrees;
    await rm(scratch, { recursive: true, force: true });
  }
}

it.skipIf(!jdkCompilerAvailable())(
  "XHTML の入力欄から同じモジュールの Bean、getter、setter の宣言行を開く",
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
      const result = await dispatchDesktopRequest(
        handlers,
        "faceletsReferences",
        [session, checkoutViewPath, crypto.randomUUID(), checkoutViewSource],
      );
      expect(result).toMatchObject({
        kind: "references",
        references: [
          {
            expression: "#{checkout.email}",
            element: "h:inputText",
            beans: [
              {
                name: "orders.Checkout",
                location: { path: checkoutBeanPath, line: 4, column: 1 },
                getters: [
                  {
                    name: "getEmail",
                    location: { path: checkoutBeanPath, line: 7, column: 5 },
                  },
                ],
                setters: [
                  {
                    name: "setEmail",
                    location: { path: checkoutBeanPath, line: 11, column: 5 },
                  },
                ],
              },
            ],
          },
        ],
      });
      const {
        location: bean,
        getters,
        setters,
      } = result.references[0].beans[0];
      for (const location of [bean, getters[0].location, setters[0].location]) {
        expect(
          await dispatchDesktopRequest(handlers, "readWorktreeLocation", [
            location,
          ]),
        ).toEqual({ content: checkoutBeanSource });
      }
    });
  },
);

it.skipIf(!jdkCompilerAvailable())(
  "実際の Jakarta @Named と JavaBeans の命名規則を照合し、型が合わない setter を除く",
  { timeout: 20_000 },
  async () => {
    await withCheckout(async (service, session, cwd) => {
      await writeFile(
        join(cwd, checkoutBeanPath),
        `package orders;
import jakarta.inject.*;
import java.util.*;
@Named
class Checkout {
  public String getURL() { return ""; }
  public Boolean isAvailable() { return true; }
  public boolean isPrimary() { return true; }
  public boolean getPrimary() { return false; }
  public String getEmail() { return ""; }
  public static void setURL(String value) {}
  private void setEmail(String value) {}
  public void setEmail(Object value) {}
  public void setEmail(Integer value) {}
  public String setEmail(String value, boolean flag) { return ""; }
  public String setURL(String value, int length) { return ""; }
  public int getEmpty(int index) { return index; }
  public void getNothing() {}
  public void setPrimary(Boolean value) {}
}
class Local {
  @interface Named { String value(); }
  @Named("checkout")
  static class Shadowed { public String getEmail() { return ""; } }
}
@jakarta.inject.Named(Other.NAME)
class Other {
  static final String NAME = "checkout";
  public String getEmail() { return ""; }
  public void setEmail(String value) {}
}
@Named
class URLFactory {
  public String getURL() { return ""; }
}
`,
      );
      const source = `<html xmlns:h="jakarta.faces.html">
  <h:inputText value="#{checkout.email}"/>
  <h:inputText value="#{checkout.primary}"/>
  <h:outputText value="#{checkout.available}"/>
  <h:outputText value="#{checkout.URL}"/>
  <h:outputText value="#{checkout.uRL}"/>
  <h:outputText value="#{uRLFactory.URL}"/>
  <h:outputText value="#{missing.email}"/>
</html>`;
      const result = await service.api.faceletsReferences(
        session,
        checkoutViewPath,
        crypto.randomUUID(),
        source,
      );
      expect(result.kind).toBe("references");
      if (result.kind !== "references")
        throw Error("宣言を読み取れませんでした。");
      expect(
        result.references.map(({ beans }) =>
          beans.map(({ name, getters, setters }) => [
            name,
            getters.map(({ name }) => name),
            setters.map(({ name }) => name),
          ]),
        ),
      ).toEqual([
        [
          ["orders.Checkout", ["getEmail"], []],
          ["orders.Other", ["getEmail"], ["setEmail"]],
        ],
        [
          ["orders.Checkout", ["isPrimary"], []],
          ["orders.Other", [], []],
        ],
        [
          ["orders.Checkout", [], []],
          ["orders.Other", [], []],
        ],
        [
          ["orders.Checkout", ["getURL"], []],
          ["orders.Other", [], []],
        ],
        [
          ["orders.Checkout", [], []],
          ["orders.Other", [], []],
        ],
        [["orders.URLFactory", ["getURL"], []]],
        [],
      ]);
    });
  },
);

it.skipIf(!jdkCompilerAvailable())(
  "XHTML やモジュールの Java 候補が検索後に変わると古い宣言を開かない",
  { timeout: 20_000 },
  async () => {
    await withCheckout(async (service, session, cwd) => {
      const search = (source: string) =>
        service.api.faceletsReferences(
          session,
          checkoutViewPath,
          crypto.randomUUID(),
          source,
        );
      const draft = checkoutViewSource.replace("<h:inputText", "<h:outputText");
      const inspectedDraft = await search(draft);
      expect(inspectedDraft.kind).toBe("references");
      if (inspectedDraft.kind !== "references")
        throw Error("編集中の式を読み取れませんでした。");
      const [reference] = inspectedDraft.references;
      expect(reference.writable).toBe(false);
      expect(reference.beans[0].setters).toEqual([]);
      const { location } = reference.beans[0].getters[0];
      expect(await service.api.readWorktreeLocation(location)).toBeUndefined();
      await service.api.write(
        session,
        checkoutViewPath,
        checkoutViewSource,
        draft,
      );
      expect(await service.api.readWorktreeLocation(location)).toEqual({
        content: checkoutBeanSource,
      });

      const addedBean = join(
        cwd,
        "store/src/main/java/orders/Alternative.java",
      );
      await writeFile(
        addedBean,
        'package orders; @jakarta.inject.Named("checkout") class Alternative {}',
      );
      expect(await service.api.readWorktreeLocation(location)).toBeUndefined();
      await rm(addedBean);
      expect(await service.api.readWorktreeLocation(location)).toEqual({
        content: checkoutBeanSource,
      });

      await writeFile(join(cwd, checkoutViewPath), "<html/>");
      expect(await service.api.readWorktreeLocation(location)).toBeUndefined();
      await rm(join(cwd, checkoutViewPath));
      expect(await service.api.readWorktreeLocation(location)).toBeUndefined();
    });
  },
);

it.skipIf(!jdkCompilerAvailable())(
  "外部型がアノテーション名を隠しうる Java クラスを候補に出さない",
  { timeout: 20_000 },
  async () => {
    await withCheckout(async (service, session, cwd) => {
      const javaDirectory = dirname(join(cwd, checkoutBeanPath));
      await writeFile(
        join(javaDirectory, "UnknownParent.java"),
        `package orders;
import jakarta.inject.Named;
@Named("checkout")
class UnknownParent extends foreign.Parent {
  public String getEmail() { return ""; }
}
`,
      );
      await writeFile(
        join(javaDirectory, "UnknownInterface.java"),
        `package orders;
import jakarta.inject.Named;
@Named("checkout")
class UnknownInterface implements foreign.Contract {
  public String getEmail() { return ""; }
}
`,
      );
      await writeFile(
        join(javaDirectory, "UnknownNamed.java"),
        `package orders;
import jakarta.inject.*;
import foreign.Named;
@Named("checkout")
class UnknownNamed {
  public String getEmail() { return ""; }
}
`,
      );
      await writeFile(
        join(javaDirectory, "UncertainWildcard.java"),
        `package orders;
import jakarta.inject.*;
import foreign.*;
@Named("checkout")
class UncertainWildcard {
  public String getEmail() { return ""; }
}
`,
      );
      await writeFile(
        join(javaDirectory, "QualifiedUncertain.java"),
        `package orders;
import foreign.*;
@jakarta.inject.Named("checkout")
class QualifiedUncertain {
  public String getEmail() { return ""; }
}
`,
      );
      const result = await service.api.faceletsReferences(
        session,
        checkoutViewPath,
        crypto.randomUUID(),
        checkoutViewSource,
      );
      expect(result.kind).toBe("references");
      if (result.kind !== "references")
        throw Error("宣言を読み取れませんでした。");
      expect(result.references[0].beans.map(({ name }) => name)).toEqual([
        "orders.Checkout",
      ]);
    });
  },
);

it.skipIf(!jdkCompilerAvailable())(
  "候補の展開が通常の 512 式分を超えると部分的な宣言一覧を返さない",
  { timeout: 20_000 },
  async () => {
    await withCheckout(async (service, session, cwd) => {
      const search = (fields: string) =>
        service.api.faceletsReferences(
          session,
          checkoutViewPath,
          crypto.randomUUID(),
          `<html xmlns:h="jakarta.faces.html">${fields}</html>`,
        );
      const input = '<h:inputText value="#{checkout.email}"/>';
      const maximum = await search(input.repeat(512));
      expect(maximum.kind).toBe("references");
      if (maximum.kind !== "references")
        throw Error("宣言を読み取れませんでした。");
      expect(maximum.references).toHaveLength(512);
      expect(maximum.references[511].beans[0].setters[0].name).toBe("setEmail");

      await writeFile(
        join(dirname(join(cwd, checkoutBeanPath)), "Alternative.java"),
        'package orders; @jakarta.inject.Named("checkout") class Alternative {}',
      );
      expect((await search(input.repeat(512))).kind).toBe(
        "tooManyDeclarations",
      );
    });
  },
);

it.skipIf(!jdkCompilerAvailable())(
  "宣言候補が少数でも長いクラス名で応答が大きくなる場合は一覧を返さない",
  { timeout: 20_000 },
  async () => {
    await withCheckout(async (service, session, cwd) => {
      const name = "Long".repeat(4096);
      await writeFile(
        join(cwd, checkoutBeanPath),
        `package orders; @jakarta.inject.Named("checkout") class ${name} {}`,
      );
      const source =
        '<html xmlns:h="jakarta.faces.html">' +
        '<h:outputText value="#{checkout.email}"/>'.repeat(128) +
        "</html>";
      expect(
        (
          await service.api.faceletsReferences(
            session,
            checkoutViewPath,
            crypto.randomUUID(),
            source,
          )
        ).kind,
      ).toBe("tooManyDeclarations");
    });
  },
);

it("対応しない XHTML、Java がないモジュール、上限を超えた Java ファイルを区別する", async () => {
  await withCheckout(async (service, session, cwd) => {
    const search = (path: string, source: string) =>
      service.api.faceletsReferences(
        session,
        path,
        crypto.randomUUID(),
        source,
      );
    expect(await search("checkout.xhtml", checkoutViewSource)).toEqual({
      kind: "outsideRoot",
    });
    expect(await search(checkoutViewPath, "<html/>")).toEqual({
      kind: "noReferences",
    });
    expect(await search(checkoutViewPath, "<html>")).toEqual({
      kind: "syntax",
    });

    const emptyModuleView = "empty/src/main/webapp/checkout.xhtml";
    const emptyModulePath = join(cwd, emptyModuleView);
    await mkdir(dirname(emptyModulePath), { recursive: true });
    await writeFile(emptyModulePath, checkoutViewSource);
    expect(await search(emptyModuleView, checkoutViewSource)).toEqual({
      kind: "projectMissingDirectory",
    });

    const oversizedSource = join(
      dirname(join(cwd, checkoutBeanPath)),
      "Oversized.java",
    );
    await writeFile(oversizedSource, " ".repeat(512 * 1024 + 1));
    expect(await search(checkoutViewPath, checkoutViewSource)).toEqual({
      kind: "incomplete",
    });
  });
});

it.skipIf(!jdkCompilerAvailable())(
  "Java の構文が壊れている場合は確認できた分だけの移動先を表示しない",
  { timeout: 20_000 },
  async () => {
    await withCheckout(async (service, session, cwd) => {
      await writeFile(
        join(dirname(join(cwd, checkoutBeanPath)), "Incomplete.java"),
        "package orders; class Incomplete {",
      );
      expect(
        await service.api.faceletsReferences(
          session,
          checkoutViewPath,
          crypto.randomUUID(),
          checkoutViewSource,
        ),
      ).toEqual({ kind: "incomplete" });
    });
  },
);

it.skipIf(!jdkCompilerAvailable())(
  "継承した getter の型に合う直接宣言の setter だけを表示する",
  { timeout: 20_000 },
  async () => {
    await withCheckout(async (service, session, cwd) => {
      await writeFile(
        join(cwd, checkoutBeanPath),
        `package orders;
import jakarta.inject.Named;
class Parent<T> {
  public T getEmail() { return null; }
}
@Named("checkout")
class Checkout extends Parent<String> {
  public void setEmail(Integer email) {}
}
@Named("checkout")
class Compatible extends Parent<String> {
  public void setEmail(String email) {}
}
`,
      );
      const result = await service.api.faceletsReferences(
        session,
        checkoutViewPath,
        crypto.randomUUID(),
        checkoutViewSource,
      );
      expect(result.kind).toBe("references");
      if (result.kind !== "references")
        throw Error("宣言を読み取れませんでした。");
      expect(
        result.references[0].beans.map(({ name, getters, setters }) => [
          name,
          getters.map(({ name }) => name),
          setters.map(({ location }) => location.line),
        ]),
      ).toEqual([
        ["orders.Checkout", [], []],
        ["orders.Compatible", [], [12]],
      ]);
    });
  },
);

it.skipIf(!jdkCompilerAvailable())(
  "Map と List の Bean はクラスを開けるが、JavaBeans のメソッドを候補に出さない",
  { timeout: 20_000 },
  async () => {
    await withCheckout(async (service, session, cwd) => {
      await writeFile(
        join(cwd, checkoutBeanPath),
        `package orders;
import java.util.ArrayList;
import java.util.HashMap;
import jakarta.inject.Named;
@Named("checkout")
class Mapping extends HashMap<String, String> {
  public String getEmail() { return ""; }
  public void setEmail(String email) {}
}
@Named("checkout")
class Listing extends ArrayList<String> {
  public String getEmail() { return ""; }
  public void setEmail(String email) {}
}
`,
      );
      const result = await service.api.faceletsReferences(
        session,
        checkoutViewPath,
        crypto.randomUUID(),
        checkoutViewSource,
      );
      expect(result.kind).toBe("references");
      if (result.kind !== "references")
        throw Error("宣言を読み取れませんでした。");
      expect(
        result.references[0].beans.map(({ name, getters, setters }) => [
          name,
          getters.map(({ name }) => name),
          setters.map(({ name }) => name),
        ]),
      ).toEqual([
        ["orders.Mapping", [], []],
        ["orders.Listing", [], []],
      ]);
    });
  },
);
