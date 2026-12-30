// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Api } from "../../../src/service.ts";
import { deferred } from "../../../test/deferred.ts";
import {
  checkoutBeanPath,
  checkoutViewPath,
  checkoutViewSource,
} from "../../../test/fixtures/facelets.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import {
  FileEditor,
  type FileEditorProps,
  type OpenEditorLocation,
} from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const title = "Facelets の EL 参照";
const session = "checkout-session";
const beanLocation = {
  session,
  path: checkoutBeanPath,
  version: "a".repeat(64),
  line: 5,
  column: 1,
  sourceFile: { path: checkoutViewPath, version: "b".repeat(64) },
  javaSnapshot: {
    path: checkoutBeanPath,
    directory: "store/src/main/java",
    version: "c".repeat(64),
    purpose: "facelets",
  },
} as const;
const getter = {
  name: "getEmail",
  location: { ...beanLocation, line: 7, column: 5 },
};
const firstSetter = {
  name: "setEmail",
  location: { ...beanLocation, line: 11, column: 5 },
};
const secondSetter = {
  name: "setEmail",
  location: { ...beanLocation, line: 11, column: 49 },
};
const checkoutBean = {
  name: "orders.Checkout",
  location: beanLocation,
  getters: [getter],
  setters: [firstSetter, secondSetter],
};
const input = {
  element: "h:inputText",
  expression: "#{checkout.email}",
  bean: "checkout",
  property: "email",
  writable: true,
  beans: [checkoutBean],
};
type Search = Api["faceletsReferences"];
type SearchResult = Awaited<ReturnType<Search>>;
const references = {
  kind: "references",
  references: [input],
} satisfies SearchResult;

function renderCheckout(overrides: Partial<FileEditorProps> = {}) {
  const openLocation = vi.fn<OpenEditorLocation>().mockResolvedValue(true);
  render(
    <SnippetLibrary>
      <FileEditor
        session={session}
        path={checkoutViewPath}
        after={checkoutViewSource}
        onSave={async () => {}}
        openLocation={openLocation}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
        {...overrides}
      />
    </SnippetLibrary>,
  );
  return openLocation;
}

function stubFaceletsSearch(search: Search) {
  const cancel = vi.fn();
  const invoke = async (operation: string, ...args: unknown[]) => {
    if (operation === "faceletsReferences")
      return search(...(args as Parameters<Search>));
    if (operation === "cancelFaceletsReferences") cancel(...args);
  };
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  return cancel;
}

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  stubMonacoEnvironment();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("Facelets の入力欄で Bean と書込候補を選び、出力欄からは読取宣言を開く", async () => {
  const guestPath = "store/src/main/java/orders/GuestCheckout.java";
  const guestBeanLocation = {
    ...beanLocation,
    path: guestPath,
    javaSnapshot: { ...beanLocation.javaSnapshot, path: guestPath },
  };
  const guestBean = {
    name: "orders.GuestCheckout",
    location: guestBeanLocation,
    getters: [
      { name: "getEmail", location: { ...guestBeanLocation, line: 9 } },
    ],
    setters: [],
  };
  const search = vi.fn<Search>().mockResolvedValue({
    kind: "references",
    references: [
      { ...input, beans: [checkoutBean, guestBean] },
      {
        ...input,
        element: "h:outputText",
        writable: false,
        beans: [{ ...checkoutBean, setters: [] }, guestBean],
      },
    ],
  });
  stubFaceletsSearch(search);
  const openLocation = renderCheckout({
    after: checkoutViewSource.replace(
      "</html>",
      '  <h:outputText value="#{checkout.email}"/>\n</html>',
    ),
  });
  const opener = await screen.findByRole("button", { name: title });
  fireEvent.click(opener);
  const panel = within(screen.getByRole("region", { name: title }));
  const rows = await panel.findAllByRole("listitem");
  expect(rows).toHaveLength(2);
  const [inputRow, outputRow] = rows.map((row) => within(row));

  expect(
    inputRow.getByText('h:inputText value="#{checkout.email}"'),
  ).toBeTruthy();
  expect(
    outputRow.getByText('h:outputText value="#{checkout.email}"'),
  ).toBeTruthy();
  expect(
    inputRow.getByRole("button", { name: /書込.*setEmail.*11 行 5 列/u }),
  ).toBeTruthy();
  expect(outputRow.queryByRole("button", { name: /書込/u })).toBeNull();
  expect(outputRow.queryByText(/書込/u)).toBeNull();
  expect(
    inputRow.getAllByRole("button", { name: /Bean クラス/u }),
  ).toHaveLength(2);
  fireEvent.click(
    inputRow.getByRole("button", {
      name: /Bean クラス.*orders\.GuestCheckout.*GuestCheckout\.java/u,
    }),
  );
  fireEvent.click(
    inputRow.getByRole("button", { name: /書込.*setEmail.*11 行 49 列/u }),
  );
  fireEvent.click(
    outputRow.getByRole("button", {
      name: /読取.*getEmail.*Checkout\.java.*7 行/u,
    }),
  );

  expect(openLocation.mock.calls.map(([location]) => location)).toEqual([
    guestBeanLocation,
    secondSetter.location,
    getter.location,
  ]);
});

it("Bean やアクセサが見つからない式には、移動できる宣言を区別して表示する", async () => {
  const search = vi.fn<Search>().mockResolvedValue({
    kind: "references",
    references: [
      { ...input, expression: "#{missing.email}", bean: "missing", beans: [] },
      {
        ...input,
        expression: "#{checkout.unknown}",
        property: "unknown",
        beans: [{ ...checkoutBean, getters: [], setters: [] }],
      },
    ],
  });
  stubFaceletsSearch(search);
  renderCheckout({
    after: checkoutViewSource.replace(
      '<h:inputText value="#{checkout.email}"/>',
      '<h:inputText value="#{missing.email}"/><h:inputText value="#{checkout.unknown}"/>',
    ),
  });
  fireEvent.click(await screen.findByRole("button", { name: title }));
  const panel = within(screen.getByRole("region", { name: title }));
  const rows = await panel.findAllByRole("listitem");
  expect(rows).toHaveLength(2);
  const [missingBean, missingAccessors] = rows.map((row) => within(row));

  expect(
    missingBean.getByText(/候補にできる @Named クラスが見つかりません/u),
  ).toBeTruthy();
  expect(missingBean.queryByRole("button")).toBeNull();
  expect(
    missingAccessors.getByText("読取 · getter の直接宣言が見つかりません。"),
  ).toBeTruthy();
  expect(
    missingAccessors.getByText("書込 · setter の直接宣言が見つかりません。"),
  ).toBeTruthy();
  expect(
    missingAccessors.getByRole("button", {
      name: /Bean クラス.*orders\.Checkout/u,
    }),
  ).toBeTruthy();
});

it("検索を閉じて再度開くと、古い応答を捨てて編集中の XHTML を検索する", async () => {
  const cancelledSearch = deferred<SearchResult>();
  const currentSearch = deferred<SearchResult>();
  const search = vi
    .fn<Search>()
    .mockReturnValueOnce(cancelledSearch.promise)
    .mockReturnValueOnce(currentSearch.promise);
  const cancel = stubFaceletsSearch(search);
  const openLocation = renderCheckout();
  const opener = await screen.findByRole("button", { name: title });
  fireEvent.click(opener);
  const panel = screen.getByRole("region", { name: title });
  expect(within(panel).getByRole("status").textContent).toBe(
    "Facelets の式を調べています…",
  );
  expect(
    within(panel).getByRole<HTMLButtonElement>("button", { name: "再検索" })
      .disabled,
  ).toBe(true);
  fireEvent.keyDown(panel, { key: "Escape" });
  const firstRequest = search.mock.calls[0][2];
  expect(cancel).toHaveBeenCalledExactlyOnceWith(session, firstRequest);
  expect(opener.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(opener);

  const draft = checkoutViewSource.replace(
    "#{checkout.email}",
    "guest@example.com",
  );
  act(() => editor.getEditors()[0].getModel()?.setValue(draft));
  fireEvent.click(opener);
  expect(search).toHaveBeenNthCalledWith(
    1,
    session,
    checkoutViewPath,
    firstRequest,
    checkoutViewSource,
  );
  const secondRequest = search.mock.calls[1][2];
  expect(secondRequest).not.toBe(firstRequest);
  expect(search).toHaveBeenNthCalledWith(
    2,
    session,
    checkoutViewPath,
    secondRequest,
    draft,
  );
  await act(async () => cancelledSearch.resolve(references));
  const newPanel = within(screen.getByRole("region", { name: title }));
  expect(newPanel.queryByRole("listitem")).toBeNull();
  expect(newPanel.getByRole("status").textContent).toBe(
    "Facelets の式を調べています…",
  );
  await act(async () => currentSearch.resolve({ kind: "noReferences" }));
  expect(newPanel.getByRole("status").textContent).toContain(
    "プロパティの式が見つかりません",
  );
  expect(openLocation).not.toHaveBeenCalled();
});

it("宣言を開けないときはパネル内で理由を読み、再検索して移動できる", async () => {
  const refreshedBeanLocation = {
    ...beanLocation,
    line: 6,
    version: "d".repeat(64),
    javaSnapshot: { ...beanLocation.javaSnapshot, version: "e".repeat(64) },
  };
  const refreshedGetter = {
    name: "getEmail",
    location: { ...refreshedBeanLocation, line: 8, column: 5 },
  };
  const search = vi
    .fn<Search>()
    .mockResolvedValueOnce(references)
    .mockResolvedValueOnce({
      kind: "references",
      references: [
        {
          ...input,
          beans: [
            {
              name: checkoutBean.name,
              location: refreshedBeanLocation,
              getters: [refreshedGetter],
              setters: [],
            },
          ],
        },
      ],
    });
  stubFaceletsSearch(search);
  const stale =
    "参照を確認できませんでした。再検索してください。XHTML を外部で変更した場合は、先に「変更を再読み込み」を押してください。";
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockRejectedValueOnce(Error("navigation interrupted"))
    .mockImplementationOnce(async (_location, _excerpt, _signal, report) => {
      report?.(stale);
      return false;
    })
    .mockResolvedValueOnce(true);
  renderCheckout({ openLocation });
  fireEvent.click(await screen.findByRole("button", { name: title }));
  const panel = within(screen.getByRole("region", { name: title }));
  const originalGetter = await panel.findByRole("button", {
    name: /読取.*getEmail.*7 行/u,
  });
  fireEvent.click(originalGetter);
  expect((await panel.findByRole("alert")).textContent).toBe(
    "宣言を開けませんでした。参照を調べ直してください。",
  );
  fireEvent.click(originalGetter);
  expect((await panel.findByRole("alert")).textContent).toBe(stale);
  fireEvent.click(panel.getByRole("button", { name: "再検索" }));
  fireEvent.click(
    await panel.findByRole("button", { name: /読取.*getEmail.*8 行/u }),
  );
  expect(panel.queryByRole("alert")).toBeNull();
  expect(search).toHaveBeenCalledTimes(2);
  expect(openLocation.mock.calls.map(([location]) => location)).toEqual([
    getter.location,
    getter.location,
    refreshedGetter.location,
  ]);
});

it.each([
  [{ kind: "syntax" }, /XHTML の構文を確認してください/u],
  [{ kind: "tooLarge" }, /512 KiB を超える XHTML/u],
  [{ kind: "tooDeep" }, /XHTML の要素の入れ子が深すぎます/u],
  [{ kind: "tooManyReferences" }, /対象の式が 512 件を超えています/u],
  [{ kind: "tooManyDeclarations" }, /Java の宣言候補が多すぎます/u],
  [{ kind: "outsideRoot" }, /src\/main\/webapp の XHTML を開いてください/u],
  [
    { kind: "projectMissingDirectory" },
    /同じモジュールに src\/main\/java がありません/u,
  ],
  [{ kind: "projectTooLarge" }, /1,024 ファイルか 16 MiB/u],
  [{ kind: "incomplete" }, /Java ソースをすべて確認できませんでした/u],
  [{ kind: "busy" }, /検索が混み合っています。再検索してください/u],
  [{ kind: "cancelled" }, /検索を取り消しました/u],
  [{ kind: "jdk" }, /JDK 17 以降の java と作業ツリーを確認してください/u],
] as const)(
  "Facelets の検索結果 $0.kind に案内を出し、再検索で候補を表示する",
  async (result, guidance) => {
    const search = vi
      .fn<Search>()
      .mockResolvedValueOnce(result)
      .mockResolvedValueOnce(references);
    stubFaceletsSearch(search);
    const openLocation = renderCheckout();
    fireEvent.click(await screen.findByRole("button", { name: title }));
    const panel = within(screen.getByRole("region", { name: title }));

    await panel.findByText(guidance);
    expect(panel.queryByRole("listitem")).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "再検索" }));
    expect(
      await panel.findByRole("button", { name: /読取.*getEmail/u }),
    ).toBeTruthy();
    expect(panel.queryByText(guidance)).toBeNull();
    expect(openLocation).not.toHaveBeenCalled();
  },
);

it("検索が途中で失敗した場合は原因を確認するための案内を表示する", async () => {
  const search = vi.fn<Search>().mockRejectedValue(Error("IPC disconnected"));
  stubFaceletsSearch(search);
  const openLocation = renderCheckout();
  fireEvent.click(await screen.findByRole("button", { name: title }));
  const panel = within(screen.getByRole("region", { name: title }));
  expect(
    await panel.findByText(
      /JDK 17 以降の java と作業ツリーを確認してください/u,
    ),
  ).toBeTruthy();
  expect(panel.queryByRole("listitem")).toBeNull();
  expect(openLocation).not.toHaveBeenCalled();
});

it.each([
  ["store/src/test/webapp/checkout.xhtml", true],
  ["store/src/main/webapp/checkout.html", true],
  [checkoutViewPath, false],
] as const)(
  "対象外のファイルや読取専用の画面には Facelets の検索を出さない (%s, 編集可 %s)",
  async (path, editable) => {
    stubFaceletsSearch(vi.fn<Search>());
    renderCheckout({ path, ...(editable ? {} : { onSave: undefined }) });
    await screen.findByText(editable ? "保存済み" : "読み取り専用");
    expect(screen.queryByRole("button", { name: title })).toBeNull();
  },
);
