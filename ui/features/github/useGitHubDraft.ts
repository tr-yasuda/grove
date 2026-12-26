import { useLayoutEffect, useState } from "react";
import { tr } from "../../shared/ja.ts";
import type { z } from "zod";
import {
  readPreference,
  writePreference,
} from "../../shared/preferenceStorage.ts";

const clearedDrafts = new EventTarget();

export function useGitHubDraft<T>(key: string, schema: z.ZodType<T>, empty: T) {
  const [value, setValue] = useState(
    () => schema.safeParse(readPreference(key)).data ?? empty,
  );
  useLayoutEffect(() => {
    function onClear(event: Event) {
      if (!(event instanceof CustomEvent)) return;
      setValue((current) =>
        JSON.stringify(schema.parse(current)) === event.detail
          ? empty
          : current,
      );
    }
    clearedDrafts.addEventListener(key, onClear);
    return () => clearedDrafts.removeEventListener(key, onClear);
  }, [key, empty, schema]);
  return {
    value,
    save(next: T) {
      setValue(next);
      writePreference(key, next);
    },
    clearSubmitted() {
      const submitted = JSON.stringify(schema.parse(value));
      const saved = schema.safeParse(readPreference(key)).data;
      if (JSON.stringify(saved) === submitted && !writePreference(key, null))
        throw Error(
          tr(
            "送信済みの下書きを消去できませんでした。再送しないでください。",
            "Could not clear the submitted draft. Do not resend it.",
          ),
        );
      clearedDrafts.dispatchEvent(new CustomEvent(key, { detail: submitted }));
    },
  };
}
