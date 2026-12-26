import { useLayoutEffect, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { z } from "zod";
import {
  readPreference,
  writePreference,
} from "../../shared/preferenceStorage.ts";

const clearedDrafts = new EventTarget();
const unsaved = new Map<string, unknown>();
const envelope = z.object({ version: z.uuid(), value: z.unknown() });

function readDraft(key: string) {
  return unsaved.get(key) ?? readPreference(key);
}

function persist(key: string, draft: unknown) {
  if (writePreference(key, draft)) unsaved.delete(key);
  else unsaved.set(key, draft);
}

export function shouldClearDraft(
  applied: boolean,
  submitted: string,
  current: string | undefined,
) {
  return applied && current === submitted;
}

function clearDraft(key: string, version: string, applied: boolean) {
  const current = envelope.safeParse(readDraft(key)).data;
  if (!shouldClearDraft(applied, version, current?.version)) return;
  if (!writePreference(key, null))
    throw Error(
      tr(
        "送信済みの下書きを消去できませんでした。再送しないでください。",
        "Could not clear the submitted draft. Do not resend it.",
      ),
    );
  unsaved.delete(key);
  clearedDrafts.dispatchEvent(new CustomEvent(key, { detail: version }));
}

export function discardAppliedDrafts(sessionId: string, versions: string[]) {
  if (!versions.length) return;
  const applied = new Set(versions);
  const scope = "[" + JSON.stringify(sessionId) + ",";
  const prefixes = [
    "draft-github-review:",
    "draft-github-rereview:",
    "draft-github-reply:",
    "draft:github:pull:",
  ].map((prefix) => prefix + scope);
  for (const key of new Set([
    ...unsaved.keys(),
    ...Object.keys(localStorage),
  ])) {
    if (!prefixes.some((prefix) => key.startsWith(prefix))) continue;
    const saved = envelope.safeParse(readDraft(key)).data;
    if (saved && applied.has(saved.version))
      clearDraft(key, saved.version, true);
  }
}

export function useGitHubDraft<T>(key: string, schema: z.ZodType<T>, empty: T) {
  const [draft, setDraft] = useState(() => {
    const saved = readDraft(key);
    const parsed = envelope.safeParse(saved).data;
    return {
      version: parsed?.version ?? crypto.randomUUID(),
      value: schema.safeParse(parsed ? parsed.value : saved).data ?? empty,
    };
  });
  useLayoutEffect(() => {
    const saved = readDraft(key);
    if (!envelope.safeParse(saved).success && schema.safeParse(saved).success)
      persist(key, draft);
    function onClear(event: Event) {
      if (!(event instanceof CustomEvent)) return;
      const version = crypto.randomUUID();
      setDraft((current) =>
        current.version === event.detail ? { version, value: empty } : current,
      );
    }
    clearedDrafts.addEventListener(key, onClear);
    return () => clearedDrafts.removeEventListener(key, onClear);
  }, [key, empty, schema, draft]);
  return {
    value: draft.value,
    draftVersion: draft.version,
    save(value: T) {
      const next = { version: crypto.randomUUID(), value };
      setDraft(next);
      persist(key, next);
    },
    clearSubmitted() {
      clearDraft(key, draft.version, true);
    },
  };
}
