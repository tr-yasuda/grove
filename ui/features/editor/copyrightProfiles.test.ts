// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import {
  loadCopyrightProfiles,
  saveCopyrightProfiles,
} from "./copyrightProfiles.ts";

const key = "grove.copyrightProfiles";
const profile = {
  name: "Grove",
  notice: "Copyright 2026 Grove contributors",
  previous: "",
};

afterEach(() => localStorage.clear());

it("保存済みのプロファイルが変更されたら古い一覧で上書きしない", () => {
  expect(loadCopyrightProfiles()).toEqual([]);
  expect(saveCopyrightProfiles([], [profile])).toBe("saved");
  expect(saveCopyrightProfiles([], [{ ...profile, name: "Other" }])).toBe(
    "changed",
  );
  expect(loadCopyrightProfiles()).toEqual([profile]);
});

it("上限を超えるプロファイルや重複名で既存の一覧を上書きしない", () => {
  expect(saveCopyrightProfiles([], [profile])).toBe("saved");
  const tooMany = Array.from({ length: 33 }, (_, index) => ({
    ...profile,
    name: `Profile ${index}`,
  }));
  expect(saveCopyrightProfiles([profile], tooMany)).toBe("full");
  expect(() => saveCopyrightProfiles([profile], [profile, profile])).toThrow(
    /Invalid input/,
  );
  expect(loadCopyrightProfiles()).toEqual([profile]);
});

it("不正な形式の保存データを読み込みや更新で消さない", () => {
  const invalid = JSON.stringify([{ name: "Grove", notice: 12 }]);
  localStorage.setItem(key, invalid);
  expect(() => loadCopyrightProfiles()).toThrow(/expected string/);
  expect(() => saveCopyrightProfiles([], [profile])).toThrow(/expected string/);
  expect(localStorage.getItem(key)).toBe(invalid);
});
