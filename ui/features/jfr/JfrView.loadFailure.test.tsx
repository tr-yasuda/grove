// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { JfrView } from "./JfrView.tsx";

vi.mock("./JfrInspector.tsx", () => {
  throw Error("JFR view could not be loaded");
});

afterEach(cleanup);

test("JFR画面の読み込み中は進捗を示し、失敗後は再起動で再試行できると伝える", async () => {
  render(<JfrView session="java" />);
  expect(screen.getByRole("status").textContent).toBe(
    "JFR の画面を開いています…",
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    "JFR の画面を読み込めませんでした。Grove を起動し直すと再試行できます。",
  );
});
