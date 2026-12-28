// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { SpringCronPanel } from "./SpringCronPanel.tsx";

afterEach(cleanup);

function previewRows(region: string) {
  return within(screen.getByRole("region", { name: region }))
    .getAllByRole("listitem")
    .map((row) => ({
      local: within(row).getByRole("strong").textContent,
      utc: within(row).getByRole("time").getAttribute("datetime"),
    }));
}

test("夏時間の切り替えで消える時刻を飛ばし、共通の基準時刻で変更前後の予定を比較する", async () => {
  render(<SpringCronPanel close={() => {}} />);
  const user = userEvent.setup();
  await user.selectOptions(
    screen.getByRole("combobox", { name: /cron の方言/ }),
    "Spring（6 欄）",
  );
  await user.click(screen.getByRole("checkbox", { name: "変更前後を比較" }));
  await user.type(
    screen.getByRole("textbox", { name: "変更前の cron 式" }),
    "0 30 2 * * *",
  );
  await user.type(
    screen.getByRole("textbox", { name: "変更後の cron 式" }),
    "0 30 3 * * *",
  );
  await user.type(
    screen.getByRole("textbox", { name: "タイムゾーン" }),
    "America/New_York",
  );
  const reference = screen.getByRole("textbox", { name: "基準時刻" });
  await user.clear(reference);
  await user.type(reference, "2026-03-07T02:30:00-05:00{Enter}");

  expect(previewRows("変更前")).toEqual([
    { local: "2026-03-09 02:30:00 UTC-04:00", utc: "2026-03-09T06:30:00Z" },
    { local: "2026-03-10 02:30:00 UTC-04:00", utc: "2026-03-10T06:30:00Z" },
    { local: "2026-03-11 02:30:00 UTC-04:00", utc: "2026-03-11T06:30:00Z" },
  ]);
  expect(previewRows("変更後")).toEqual([
    { local: "2026-03-07 03:30:00 UTC-05:00", utc: "2026-03-07T08:30:00Z" },
    { local: "2026-03-08 03:30:00 UTC-04:00", utc: "2026-03-08T07:30:00Z" },
    { local: "2026-03-09 03:30:00 UTC-04:00", utc: "2026-03-09T07:30:00Z" },
  ]);
});

test("オフセットを直して再計算し、比較解除後は変更後の式だけを調べる", async () => {
  const close = vi.fn();
  render(<SpringCronPanel close={close} />);
  const user = userEvent.setup();
  const submit = screen.getByRole("button", { name: "次の一致を調べる" });
  await user.click(submit);
  expect(screen.getByText("cron の方言を選んでください。")).toBeDefined();
  await user.selectOptions(
    screen.getByRole("combobox", { name: /cron の方言/ }),
    "Spring（6 欄）",
  );
  await user.click(screen.getByRole("checkbox", { name: "変更前後を比較" }));
  await user.click(screen.getByRole("textbox", { name: "変更前の cron 式" }));
  await user.paste("${jobs.backfill}");
  await user.type(
    screen.getByRole("textbox", { name: "変更後の cron 式" }),
    "@daily",
  );
  await user.type(
    screen.getByRole("textbox", { name: "タイムゾーン" }),
    "GMT+05:30",
  );
  const reference = screen.getByRole("textbox", { name: "基準時刻" });
  await user.clear(reference);
  await user.type(reference, "2026-12-01T00:00:00");
  await user.click(submit);
  expect(screen.getByText(/基準時刻に UTC オフセット付き/)).toBeDefined();
  expect(screen.queryByRole("region", { name: "変更後" })).toBeNull();

  await user.type(reference, "Z");
  await user.click(submit);
  expect(
    within(screen.getByRole("region", { name: "変更前" })).getByText(
      /実行時に解決される式/,
    ),
  ).toBeDefined();
  expect(previewRows("変更後")[0]).toEqual({
    local: "2026-12-02 00:00:00 UTC+05:30",
    utc: "2026-12-01T18:30:00Z",
  });

  await user.click(screen.getByRole("checkbox", { name: "変更前後を比較" }));
  expect(screen.queryByRole("region", { name: "変更後" })).toBeNull();
  expect(
    screen.queryByRole("textbox", { name: "変更前の cron 式" }),
  ).toBeNull();
  await user.click(submit);
  expect(screen.queryByText(/実行時に解決される式/)).toBeNull();
  expect(previewRows("次の一致")[0].utc).toBe("2026-12-01T18:30:00Z");
  await user.click(screen.getByRole("button", { name: "閉じる" }));
  expect(close).toHaveBeenCalledOnce();
});
