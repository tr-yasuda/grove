import { expect, it } from "vitest";
import { localeCandidates, parseBundleLocale } from "./locales.ts";

function candidates(suffix: string) {
  const locale = parseBundleLocale(suffix);
  if (!locale) throw Error(suffix);
  return localeCandidates(locale);
}

it("繁体字候補を地域だけの候補より先に調べる", () => {
  expect(candidates("zh_TW")).toEqual([
    ["zh_Hant_TW"],
    ["zh_Hant"],
    ["zh_TW"],
    ["zh"],
    [""],
  ]);
  expect(candidates("zh_Hant")).toEqual([["zh_Hant"], ["zh_TW"], ["zh"], [""]]);
  expect(candidates("zh_SG")).toEqual([
    ["zh_Hans_SG"],
    ["zh_Hans"],
    ["zh_SG"],
    ["zh"],
    [""],
  ]);
});

it("スクリプトなしの候補を含め、バリアントを末尾から外す", () => {
  expect(candidates("en_Latn_US_WINDOWS_VISTA")).toEqual([
    ["en_Latn_US_WINDOWS_VISTA"],
    ["en_Latn_US_WINDOWS"],
    ["en_Latn_US"],
    ["en_Latn"],
    ["en_US_WINDOWS_VISTA"],
    ["en_US_WINDOWS"],
    ["en_US"],
    ["en"],
    [""],
  ]);
  expect(candidates("en__POSIX")).toEqual([["en__POSIX"], ["en"], [""]]);
});

it("ノルウェー語の同名候補と旧言語コードを JDK 21 の順に調べる", () => {
  expect(candidates("no_NO_NY")).toEqual([
    ["nn_NO"],
    ["nn"],
    ["no_NO_NY"],
    ["no_NO"],
    ["no"],
    [""],
  ]);
  expect(candidates("nb_NO")).toEqual([
    ["nb_NO"],
    ["no_NO"],
    ["nb"],
    ["no"],
    [""],
  ]);
  expect(candidates("iw_IL")).toEqual([["he_IL", "iw_IL"], ["he", "iw"], [""]]);
});

it("言語が空のロケールでは国だけの候補から基準ファイルへ戻る", () => {
  expect(candidates("_US")).toEqual([["_US"], [""]]);
});

it("言語なしでスクリプトだけの候補は国だけの候補より先に基準ファイルを参照する", () => {
  expect(candidates("_Latn_CN")).toEqual([["_Latn_CN"], [""], ["_CN"], [""]]);
  expect(parseBundleLocale("_Latn")).toBeUndefined();
});

it.for(["", "en_", "en_us", "en_US_bad.variant"])(
  "不完全または無効なロケール接尾辞 %j を候補にしない",
  (suffix) => {
    expect(parseBundleLocale(suffix)).toBeUndefined();
  },
);

it("中国語の未知の地域に勝手に簡体字や繁体字を割り当てない", () => {
  expect(candidates("zh_US")).toEqual([["zh_US"], ["zh"], [""]]);
  expect(candidates("zh_Latn")).toEqual([["zh_Latn"], ["zh"], [""]]);
});

it("ノルウェー語の旧ファイルを開くと地域を維持した同義語を次に調べる", () => {
  expect(candidates("no_NO")).toEqual([
    ["no_NO"],
    ["nb_NO"],
    ["no"],
    ["nb"],
    [""],
  ]);
});
