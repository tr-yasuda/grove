// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActivityLog } from "./ActivityLog.tsx";
import { JobResultView } from "../build/JobResultView.tsx";
import type { Entry } from "../../../src/store.ts";
vi.mock("../build/JobResultView.tsx", () => ({
  JobResultView: vi.fn(() => null),
}));
afterEach(cleanup);

it("再取得で同内容のタスク結果が別オブジェクトになっても描画せず、版や結果の変更は表示する", () => {
  function page(observed: string, command = "make test") {
    const jobResult = {
      command,
      state: "failed" as const,
      revision: "a".repeat(40),
      locations: [],
    };
    const event: Entry = {
      seq: 1,
      sid: "session",
      kind: "jobResult",
      time: 1,
      text: JSON.stringify(jobResult),
      jobResult,
    };
    return (
      <ActivityLog events={[event]} filter="Activity" observed={observed} />
    );
  }
  const view = render(page("a"));
  view.rerender(page("a"));
  expect(JobResultView).toHaveBeenCalledTimes(1);
  view.rerender(page("b"));
  expect(JobResultView).toHaveBeenCalledTimes(2);
  view.rerender(page("b", "make check"));
  expect(JobResultView).toHaveBeenCalledTimes(3);
});
