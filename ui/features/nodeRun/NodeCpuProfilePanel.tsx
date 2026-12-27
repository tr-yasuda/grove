import { useEffect, useRef, useState } from "react";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import type { NodeCpuProfile } from "../../../src/modules/nodeRun/contract.ts";
import { tr } from "../../shared/ja.ts";

function frameName(name: string) {
  if (name === "(idle)") return tr("待機", "Idle");
  if (name === "(program)") return tr("プログラム", "Program");
  if (name === "(garbage collector)")
    return tr("ガベージコレクション", "Garbage collection");
  return name || tr("名前なし", "Anonymous");
}

export function NodeCpuProfilePanel({
  profile,
  openLocation,
}: {
  profile: NodeCpuProfile;
  openLocation: (
    location: WorktreeLocation,
    signal: AbortSignal,
  ) => Promise<boolean>;
}) {
  const [openFailed, setOpenFailed] = useState(false);
  const navigation = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => navigation.current?.abort(), []);

  async function open(location: WorktreeLocation) {
    navigation.current?.abort();
    const request = new AbortController();
    navigation.current = request;
    setOpenFailed(false);
    const opened = await openLocation(location, request.signal).catch(
      () => false,
    );
    if (!opened && !request.signal.aborted) setOpenFailed(true);
  }

  const title = tr("CPU 計測結果", "CPU profile");
  const locale = tr("ja", "en");
  const count = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  return (
    <section
      aria-label={title}
      className="border-b border-grove-line px-3 py-2"
    >
      <strong>{title}</strong>
      {profile.kind === "ready" ? (
        <>
          <p className="mt-1 mb-2 text-grove-dim">
            {tr(
              `各フレームが、待機を含むメインスレッドの全 ${count.format(profile.totalSamples)} サンプルに占める割合です。`,
              `Each frame’s share of ${count.format(profile.totalSamples)} main-thread samples, including idle samples.`,
            )}
          </p>
          {openFailed && (
            <p role="alert" className="mt-1 mb-2 text-[#ffaaa2]">
              {tr(
                "計測したソースの位置を開けませんでした。保存した版を確認してください。",
                "Could not open the profiled location. Check the saved file version.",
              )}
            </p>
          )}
          <table
            aria-label={tr("上位フレーム", "Top frames")}
            className="w-full table-fixed text-left"
          >
            <thead className="sticky top-0 bg-[#1a231e]">
              <tr>
                <th scope="col" className="px-1 py-1">
                  {tr("フレーム", "Frame")}
                </th>
                <th scope="col" className="w-18 px-1 py-1 text-right">
                  {tr("サンプル", "Samples")}
                </th>
                <th scope="col" className="w-15 px-1 py-1 text-right">
                  {tr("割合", "Share")}
                </th>
              </tr>
            </thead>
            <tbody>
              {profile.frames.map(
                ({ functionName, line, label, samples, location }, index) => {
                  const name = frameName(functionName);
                  const source = label + (label && line ? `:${line}` : "");
                  const fraction = samples / profile.totalSamples;
                  return (
                    <tr
                      key={index}
                      className="border-b border-grove-line align-top last:border-0"
                    >
                      <td className="px-1 py-1 wrap-anywhere">
                        {location ? (
                          <button
                            className="block max-w-full text-left underline underline-offset-2 hover:text-white"
                            type="button"
                            onClick={() => void open(location)}
                          >
                            {name}
                          </button>
                        ) : (
                          <span>{name}</span>
                        )}
                        {source && (
                          <code className="block text-grove-dim">{source}</code>
                        )}
                      </td>
                      <td className="px-1 py-1 text-right tabular-nums">
                        {count.format(samples)}
                      </td>
                      <td className="px-1 py-1 text-right tabular-nums">
                        {percent.format(fraction)}
                      </td>
                    </tr>
                  );
                },
              )}
            </tbody>
          </table>
        </>
      ) : (
        <output className="mt-1 mb-0 block text-grove-dim">
          {profile.kind === "discarded"
            ? tr(
                "この実行のサンプルを破棄しました。",
                "Samples for this run were discarded.",
              )
            : tr(
                "CPU サンプルを取得できませんでした。Node.js のバージョンと標準エラーを確認してください。",
                "No CPU samples were collected. Check the Node.js version and standard error.",
              )}
        </output>
      )}
    </section>
  );
}
