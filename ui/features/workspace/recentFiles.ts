import { useEffect, useState } from "react";
import {
  readPreference,
  writePreference,
} from "../../shared/preferenceStorage.ts";

import { RECENT_FILES_KEY } from "../../shared/reviewStorage.ts";
const FILES_PER_SESSION = 20;
// Leave room in localStorage for session settings and review drafts.
const STORAGE_LIMIT_UTF16 = (256 * 1024) / 2;
type RecentFiles = { sessionId: string; paths: string[] }[];

function readRecentFiles(): RecentFiles {
  const stored = readPreference(RECENT_FILES_KEY);
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((entry: unknown) => {
    if (
      !entry ||
      typeof entry !== "object" ||
      !("sessionId" in entry) ||
      typeof entry.sessionId !== "string" ||
      !("paths" in entry) ||
      !Array.isArray(entry.paths)
    )
      return [];
    const paths = entry.paths.filter(
      (path: unknown): path is string => typeof path === "string" && !!path,
    );
    return [
      {
        sessionId: entry.sessionId,
        paths: [...new Set(paths)].slice(0, FILES_PER_SESSION),
      },
    ];
  });
}

export function useRecentFiles(sessionId: string) {
  const [history, setHistory] = useState(readRecentFiles);

  useEffect(() => {
    if (history.length) writePreference(RECENT_FILES_KEY, history);
  }, [history]);

  function rememberFile(path: string, explicit = true) {
    setHistory((current) => {
      const sessionIndex = current.findIndex(
        (entry) => entry.sessionId === sessionId,
      );
      const paths = current[sessionIndex]?.paths ?? [];
      if (!explicit && paths.includes(path)) return current;
      if (sessionIndex === 0 && paths[0] === path) return current;
      const sessionPaths = [
        path,
        ...paths.filter((previous) => previous !== path),
      ].slice(0, FILES_PER_SESSION);
      const updated = [
        { sessionId, paths: sessionPaths },
        ...current.filter((entry) => entry.sessionId !== sessionId),
      ];
      while (JSON.stringify(updated).length > STORAGE_LIMIT_UTF16) {
        if (updated.length > 1) updated.pop();
        else if (sessionPaths.length > 1) sessionPaths.pop();
        else return current;
      }
      return updated;
    });
  }

  return {
    recentFiles:
      history.find((entry) => entry.sessionId === sessionId)?.paths ?? [],
    rememberFile,
  };
}
