// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SpringPropertiesDialog } from "./SpringPropertiesDialog.tsx";

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

test("型と説明を確認して補完するキーを選べる", async () => {
  const choose = vi.fn();
  render(
    <SpringPropertiesDialog
      prefix="demo.mo"
      configuration={{
        kind: "ready",
        properties: [
          {
            name: "demo.mode",
            type: "java.lang.String",
            description: "Connection mode.",
          },
          { name: "demo.retries", type: "java.lang.Integer" },
        ],
      }}
      choose={choose}
      close={() => {}}
    />,
  );
  const dialog = screen.getByRole("dialog", { name: "Spring Boot 設定候補" });
  expect(dialog.textContent).toContain("java.lang.String");
  expect(dialog.textContent).toContain("Connection mode.");
  expect(screen.queryByRole("button", { name: "demo.retries" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "demo.mode" }));
  expect(choose).toHaveBeenCalledExactlyOnceWith("demo.mode");
});

test("廃止されたキーの理由を表示し、代替キーを選べる", async () => {
  const choose = vi.fn();
  render(
    <SpringPropertiesDialog
      prefix="demo.old"
      configuration={{
        kind: "ready",
        properties: [
          {
            name: "demo.old",
            deprecation: {
              level: "error",
              replacement: "demo.mode",
              reason: "Use the new connection strategy.",
            },
          },
        ],
      }}
      choose={choose}
      close={() => {}}
    />,
  );
  expect(screen.getByText("Use the new connection strategy.")).toBeDefined();
  expect(screen.queryByRole("button", { name: "demo.old" })).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "demo.mode を使う" }),
  );
  expect(choose).toHaveBeenCalledExactlyOnceWith("demo.mode");
});

test("値の候補はカーソルがあるキーに対応する宣言を表示する", async () => {
  const choose = vi.fn();
  render(
    <SpringPropertiesDialog
      prefix=""
      propertyName="demo.mode"
      configuration={{
        kind: "ready",
        properties: [
          {
            name: "demo.mode",
            type: "java.lang.String",
            values: [
              { value: "reliable", description: "Wait for confirmation." },
            ],
          },
          { name: "demo.retries", values: [{ value: "3" }] },
        ],
      }}
      choose={choose}
      close={() => {}}
    />,
  );
  expect(screen.getByText("Wait for confirmation.")).toBeDefined();
  expect(screen.queryByRole("button", { name: "3" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "reliable" }));
  expect(choose).toHaveBeenCalledExactlyOnceWith("reliable");
});

test.each(["demo.firstName", "demo.first_name"])(
  "値の候補を開いたキー %s が一意に対応する Spring Boot の正規名を使う",
  (propertyName) => {
    render(
      <SpringPropertiesDialog
        prefix=""
        propertyName={propertyName}
        configuration={{
          kind: "ready",
          properties: [
            { name: "demo.first-name", values: [{ value: "Fern" }] },
            {
              name: "demo.first.name",
              values: [{ value: "Different section" }],
            },
          ],
        }}
        choose={() => {}}
        close={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Fern" })).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Different section" }),
    ).toBeNull();
  },
);

test("キーの入力が別表記でも対応先が一つなら正規名を補完できる", () => {
  render(
    <SpringPropertiesDialog
      prefix="demo.firstName"
      configuration={{
        kind: "ready",
        properties: [{ name: "demo.first-name" }, { name: "demo.first.name" }],
      }}
      choose={() => {}}
      close={() => {}}
    />,
  );
  expect(screen.getByRole("button", { name: "demo.first-name" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "demo.first.name" })).toBeNull();
});

test.each([
  ["demo.first_name", false],
  ["demo.firstname", true],
])(
  "同じ正規化結果が複数あるキー %s では完全一致だけを使う",
  (propertyName, expected) => {
    render(
      <SpringPropertiesDialog
        prefix=""
        propertyName={propertyName}
        configuration={{
          kind: "ready",
          properties: [
            { name: "demo.first-name", values: [{ value: "Other spelling" }] },
            { name: "demo.firstname", values: [{ value: "Exact" }] },
          ],
        }}
        choose={() => {}}
        close={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: "Other spelling" })).toBeNull();
    const exact = screen.queryByRole("button", { name: "Exact" });
    expect(exact !== null).toBe(expected);
  },
);
