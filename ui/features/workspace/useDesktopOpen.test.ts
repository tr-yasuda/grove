// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { useDesktopOpen } from "./useDesktopOpen.ts";

afterEach(() => cleanup());

function notificationSource() {
  const attached = deferred<() => void>();
  const unsubscribe = vi.fn();
  window.grove = {
    invoke: vi.fn(),
    on: () => () => {},
    onDesktopOpen: (notify) => {
      attached.resolve(notify);
      return unsubscribe;
    },
  };
  return { attached, unsubscribe };
}

it("読み込みと通知が重なっても同じ要求を重複取得せず、後続の要求を処理する", async () => {
  const { attached } = notificationSource();
  const reading = deferred<boolean>();
  const take = vi
    .fn<(_: AbortSignal) => Promise<boolean>>()
    .mockReturnValueOnce(reading.promise)
    .mockResolvedValueOnce(true)
    .mockResolvedValue(false);
  const reportFailure = vi.fn();
  const { rerender } = renderHook(
    ({ loaded }) => useDesktopOpen(loaded, take, reportFailure),
    { initialProps: { loaded: false } },
  );
  expect(take).not.toHaveBeenCalled();
  rerender({ loaded: true });
  const notify = await attached.promise;
  act(() => notify());
  expect(take).toHaveBeenCalledOnce();
  await act(async () => reading.resolve(false));
  expect(take).toHaveBeenCalledTimes(3);
  expect(reportFailure).not.toHaveBeenCalled();
});

it("IPC取得に失敗したら再試行でき、画面を閉じた後の失敗は表示しない", async () => {
  const { attached, unsubscribe } = notificationSource();
  const reading = deferred<boolean>();
  const take = vi
    .fn<(_: AbortSignal) => Promise<boolean>>()
    .mockRejectedValueOnce(Error("一時的な失敗"))
    .mockReturnValueOnce(
      reading.promise.then(() => {
        throw Error("画面の終了後に届いた失敗");
      }),
    );
  const reportFailure = vi.fn();
  const { unmount } = renderHook(() =>
    useDesktopOpen(true, take, reportFailure),
  );
  const notify = await attached.promise;
  await waitFor(() => expect(reportFailure).toHaveBeenCalledOnce());
  act(() => notify());
  expect(take).toHaveBeenCalledTimes(2);
  const signal = take.mock.calls[1][0];
  unmount();
  expect(signal.aborted).toBe(true);
  expect(unsubscribe).toHaveBeenCalledOnce();
  await act(async () => reading.resolve(true));
  act(() => notify());
  expect(take).toHaveBeenCalledTimes(2);
  expect(reportFailure).toHaveBeenCalledOnce();
});
