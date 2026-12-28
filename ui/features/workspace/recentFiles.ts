import { useEffect, useState } from "react";
import {
  readPreference,
  writePreference,
} from "../../shared/preferenceStorage.ts";

import { RECENT_FILES_KEY } from "../../shared/reviewStorage.ts";
const FILES_PER_SESSION = 20;
const LOCATIONS_PER_SESSION = 50;
// Leave room in localStorage for session settings and review drafts.
const STORAGE_LIMIT_UTF16 = (256 * 1024) / 2;
export type RecentLocation = {
  path: string;
  line: number;
  column: number;
  version: string;
  kind: "viewed" | "edited";
};

type SessionHistory = {
  sessionId: string;
  paths: string[];
  locations: RecentLocation[];
};

function isLocation(entry: unknown): entry is RecentLocation {
  return (
    !!entry &&
    typeof entry === "object" &&
    "path" in entry &&
    typeof entry.path === "string" &&
    !!entry.path &&
    "line" in entry &&
    typeof entry.line === "number" &&
    Number.isSafeInteger(entry.line) &&
    entry.line > 0 &&
    "column" in entry &&
    typeof entry.column === "number" &&
    Number.isSafeInteger(entry.column) &&
    entry.column > 0 &&
    "version" in entry &&
    typeof entry.version === "string" &&
    /^[a-f0-9]{64}$/.test(entry.version) &&
    "kind" in entry &&
    (entry.kind === "viewed" || entry.kind === "edited")
  );
}

function readRecentFiles(): SessionHistory[] {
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
        locations:
          "locations" in entry && Array.isArray(entry.locations)
            ? entry.locations.filter(isLocation).slice(0, LOCATIONS_PER_SESSION)
            : [],
      },
    ];
  });
}

export function useRecentFiles(sessionId: string) {
  const [history, setHistory] = useState(readRecentFiles);

  useEffect(() => {
    if (history.length) writePreference(RECENT_FILES_KEY, history);
  }, [history]);

  function rememberFile(path: string, explicit = true, owner = sessionId) {
    if (!owner) return;
    setHistory((current) => {
      const sessionIndex = current.findIndex(
        (entry) => entry.sessionId === owner,
      );
      const previous = current[sessionIndex];
      const paths = previous?.paths ?? [];
      if (
        (!explicit && paths.includes(path)) ||
        (sessionIndex === 0 && paths[0] === path)
      )
        return current;
      const next = {
        sessionId: owner,
        paths: [path, ...paths.filter((file) => file !== path)].slice(
          0,
          FILES_PER_SESSION,
        ),
        locations: previous?.locations ?? [],
      };
      const updated = [
        next,
        ...current.filter((entry) => entry.sessionId !== owner),
      ];
      while (JSON.stringify(updated).length > STORAGE_LIMIT_UTF16) {
        if (updated.length > 1) updated.pop();
        else if (next.locations.length)
          next.locations = next.locations.slice(0, -1);
        else if (next.paths.length > 1) next.paths = next.paths.slice(0, -1);
        else return current;
      }
      return updated;
    });
  }

  function rememberLocation(location: RecentLocation, owner = sessionId) {
    if (!owner) return;
    const samePosition = (saved: RecentLocation) =>
      saved.path === location.path &&
      saved.line === location.line &&
      saved.column === location.column;
    setHistory((current) => {
      const sessionIndex = current.findIndex(
        (entry) => entry.sessionId === owner,
      );
      const previous = current[sessionIndex];
      const locations = previous?.locations ?? [];
      const saved = locations.find(samePosition);
      const latest =
        saved?.version === location.version &&
        (saved.kind === location.kind || saved.kind === "edited")
          ? saved
          : location;
      if (locations[0] === latest) return current;
      const next = {
        sessionId: owner,
        paths: previous?.paths ?? [],
        locations: [
          latest,
          ...locations.filter((record) => !samePosition(record)),
        ].slice(0, LOCATIONS_PER_SESSION),
      };
      // A digest can finish after the user opens a file in another session.
      // Keep the file history order and trim only positions from this session.
      const updated = current.slice();
      updated[sessionIndex < 0 ? current.length : sessionIndex] = next;
      while (JSON.stringify(updated).length > STORAGE_LIMIT_UTF16) {
        if (next.locations.length === 1) return current;
        next.locations.pop();
      }
      return updated;
    });
  }

  const current = history.find((entry) => entry.sessionId === sessionId);
  return {
    recentFiles: current?.paths ?? [],
    recentLocations: current?.locations ?? [],
    rememberFile,
    rememberLocation,
  };
}
