// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { it, expect, afterEach, vi } from "vitest";
import { QuintTools } from "./QuintTools.tsx";
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});
function expand() {
  fireEvent.click(screen.getByRole("button", { name: /Quint の仕様と実装/ }));
}
it("仕様の対応先を同じリポジトリで共有し、存在しないファイルは開かない", () => {
  const open = vi.fn();
  const props = {
    open,
    id: "1",
    repo: "repo",
    files: ["spec.qnt", "main.ts"],
    busy: false,
    done: vi.fn(),
    events: [],
    observed: "",
  };
  const view = render(<QuintTools {...props} />);
  expand();
  fireEvent.change(screen.getByLabelText("対応先のパスを検索"), {
    target: { value: "main" },
  });
  fireEvent.click(screen.getByText("紐付ける main.ts"));
  fireEvent.click(screen.getByText("main.ts"));
  expect(open).toHaveBeenCalledWith("main.ts");
  view.rerender(<QuintTools {...props} id="2" files={["spec.qnt"]} />);
  expect(screen.getByText("main.ts").hasAttribute("disabled")).toBe(true);
  view.rerender(<QuintTools {...props} id="3" repo="other" />);
  expect(screen.queryByText("main.ts")).toBeNull();
});
it("反例を表示し確認前には実行しない", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce([
      { mode: "run", key: "k", command: "quint run spec.qnt" },
    ]);
  vi.stubGlobal("grove", { invoke });
  const rev = "a".repeat(40);
  const done = vi.fn();
  render(
    <QuintTools
      id="1"
      repo="repo"
      open={vi.fn()}
      busy={false}
      files={["spec.qnt"]}
      done={done}
      observed={rev}
      events={[
        {
          seq: 1,
          sid: "1",
          time: 1,
          text: "",
          kind: "jobResult",
          jobResult: {
            state: "failed",
            command: "quint run spec.qnt",
            revision: rev,
            locations: [],
            quint: { mode: "run", path: "spec.qnt", output: "[State 2]" },
          },
        },
      ]}
    />,
  );
  expand();
  expect(screen.getByText("[State 2]")).toBeTruthy();
  fireEvent.click(screen.getByText("quint run"));
  const confirm = await screen.findByText("Quint を実行");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("quintChecks", "1", "spec.qnt", "safe");
  fireEvent.click(confirm);
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledWith("run", "1", "", [], "k");
});
