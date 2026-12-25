import { useEffect, useState } from "react";
import { createClock } from "./time.ts";
import { english } from "./ja.ts";

import { readPreference, writePreference } from "./preferenceStorage.ts";

export function usePref<T>(key: string, fallback: T) {
  const [value, set] = useState<T>(
    () => (readPreference(key) as T | null) ?? fallback,
  );
  useEffect(() => {
    writePreference(key, value);
  }, [key, value]);
  return [value, set] as const;
}
export const short = (path: string) => path.split(/[\\/]/).at(-1);
export const clock = createClock(english ? "en-GB" : "ja-JP");
