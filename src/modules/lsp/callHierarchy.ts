import { randomUUID } from "node:crypto";
import { z } from "zod";
import { fileTextVersion } from "../editor/location.ts";
import { checked, fileIdentity, readCheckedBytes } from "../git/files.ts";
import { text as editorText } from "../git/validation.ts";
import { inAngularProject } from "./angularProject.ts";
import {
  LANGUAGE_SERVER_BUFFER_BYTES,
  type CallHierarchyNode,
  type CallHierarchyQuery,
  type CallHierarchyResult,
  type Range,
  type Snapshot,
} from "./contracts.ts";
import { jdtContentsLabel } from "./javaSource.ts";
import {
  alignedRange,
  comparePositions,
  languageServerRange,
  worktreePathForUri,
} from "./responses.ts";

const MAX_NODES_PER_RESPONSE = 100;
const MAX_SITES_PER_NODE = 100;
const MAX_SITES_PER_RESPONSE = 1000;
const MAX_SOURCE_BYTES_PER_RESPONSE = 8 * 1024 * 1024;
// A byte limit alone still allows millions of empty lines in the main process.
const MAX_SOURCE_LINES_PER_RESPONSE = 100_000;
const MAX_NODES_PER_SEARCH = 1000;
const MAX_ITEM_BYTES_PER_SEARCH = 4 * 1024 * 1024;
const MAX_LABEL_CODE_UNITS = 1000;
const MAX_PREVIEW_CODE_UNITS = 240;

const hierarchyItem = z.object({
  name: z.string().refine((name) => name.trim() !== ""),
  detail: z.string().optional(),
  kind: z.int().positive(),
  uri: z.string().max(16_384),
  range: languageServerRange,
  selectionRange: languageServerRange,
});
const incomingCall = z.object({
  from: z.unknown(),
  fromRanges: z.array(z.unknown()),
});
const outgoingCall = z.object({
  to: z.unknown(),
  fromRanges: z.array(z.unknown()),
});

type Document = Pick<Snapshot, "path" | "text"> & { lines: readonly string[] };
type FileVersion = { path: string; identity: string };
type Source = { lines: readonly string[]; version: string; file?: FileVersion };
type HierarchyItem = {
  raw: unknown;
  bytes: number;
  path: string;
  file?: FileVersion;
  parent?: HierarchyItem;
};
type Candidate = {
  node: Omit<CallHierarchyNode, "id" | "key">;
  key: string;
  item?: HierarchyItem;
};

async function matchesFile(cwd: string, { path, identity }: FileVersion) {
  try {
    return fileIdentity((await checked(cwd, path)).stat) === identity;
  } catch {
    return false;
  }
}

function containsRange(outer: Range, inner: Range) {
  return (
    comparePositions(outer.start, inner.start) <= 0 &&
    comparePositions(inner.end, outer.end) <= 0
  );
}

function label(value: string) {
  return value.slice(0, MAX_LABEL_CODE_UNITS);
}

function orderedFields(_key: string, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

type Bounds = { first: number; last: number };

function preview(line: string, range: Range, bounds: Map<string, Bounds>) {
  const start = range.start.character;
  const end =
    range.end.line === range.start.line ? range.end.character : line.length;
  let content = bounds.get(line);
  if (!content) {
    content = {
      first: line.length - line.trimStart().length,
      last: line.trimEnd().length,
    };
    bounds.set(line, content);
  }
  const displayStart = Math.min(start, content.first);
  const displayEnd = Math.max(end, content.last);
  let first = Math.min(
    Math.max(displayStart, start - MAX_PREVIEW_CODE_UNITS / 2),
    Math.max(displayStart, displayEnd - MAX_PREVIEW_CODE_UNITS),
  );
  // UTF-16 excerpt boundaries must keep surrogate pairs intact for the highlight.
  if (line.charCodeAt(first) >= 0xdc00 && line.charCodeAt(first) <= 0xdfff)
    first--;
  let last = Math.min(displayEnd, first + MAX_PREVIEW_CODE_UNITS);
  if (line.charCodeAt(last) >= 0xdc00 && line.charCodeAt(last) <= 0xdfff)
    last--;
  const prefix = first > displayStart ? "…" : "";
  return {
    text: prefix + line.slice(first, last) + (last < displayEnd ? "…" : ""),
    ...(end > start && {
      previewRange: {
        start: prefix.length + start - first,
        end: prefix.length + Math.min(end, last) - first,
      },
    }),
  };
}

export class CallHierarchySearch {
  readonly controller = new AbortController();
  private readonly items = new Map<string, HierarchyItem>();
  private readonly keys = new Map<string, string>();
  private itemBytes = 0;
  private displayedNodes = 0;
  private readonly cwd: string;
  private readonly document: Document;
  private readonly angularProject: string | undefined;
  private readonly java: boolean;

  constructor(
    cwd: string,
    document: Document,
    angularProject: string | undefined,
    java: boolean,
  ) {
    this.cwd = cwd;
    this.document = document;
    this.angularProject = angularProject;
    this.java = java;
  }

  target(id: string) {
    return this.items.get(id);
  }

  async currentBranch(item: HierarchyItem, signal: AbortSignal) {
    const checkedPaths = new Set<string>();
    for (let node: HierarchyItem | undefined = item; node; node = node.parent) {
      if (signal.aborted) return false;
      if (!node.file || checkedPaths.has(node.file.path)) continue;
      if (!(await matchesFile(this.cwd, node.file))) return false;
      checkedPaths.add(node.file.path);
    }
    return !signal.aborted;
  }

  async collect(
    reply: unknown,
    kind: CallHierarchyQuery["kind"],
    parent: HierarchyItem | undefined,
    requestedAt: number,
    signal: AbortSignal,
  ) {
    if (reply === null) return { candidates: [], excluded: false };
    if (!Array.isArray(reply)) return;
    const files = new Map<string, Source | undefined>();
    const lineBounds = new Map<string, Bounds>();
    let remainingBytes = MAX_SOURCE_BYTES_PER_RESPONSE;
    let remainingLines = MAX_SOURCE_LINES_PER_RESPONSE;
    const sourceFor = async (path: string) => {
      if (files.has(path)) return files.get(path);
      let source: Source | undefined;
      try {
        if (
          this.angularProject !== undefined &&
          !(await inAngularProject(this.cwd, this.angularProject, path))
        )
          return;
        const checkedFile = await checked(this.cwd, path);
        if (path === this.document.path) {
          let version = fileTextVersion(this.document.text);
          if (checkedFile.stat.size <= LANGUAGE_SERVER_BUFFER_BYTES + 3) {
            const disk = editorText(await readCheckedBytes(checkedFile));
            const lines = disk.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
            if (
              lines.length === this.document.lines.length &&
              lines.every((line, index) => line === this.document.lines[index])
            )
              version = fileTextVersion(disk);
          }
          source = { lines: this.document.lines, version };
        } else if (
          remainingLines > 0 &&
          checkedFile.stat.ctimeMs < requestedAt &&
          Date.now() >= requestedAt &&
          checkedFile.stat.size <= remainingBytes
        ) {
          remainingBytes -= checkedFile.stat.size;
          const disk = editorText(await readCheckedBytes(checkedFile));
          const lines = disk
            .replace(/^\uFEFF/, "")
            .split(/\r\n|\n|\r/, remainingLines + 1);
          remainingLines -= lines.length;
          if (remainingLines < 0) return;
          source = {
            lines,
            version: fileTextVersion(disk),
            file: { path, identity: fileIdentity(checkedFile.stat) },
          };
        }
      } catch {
        // A result may refer to a file removed or replaced before it can be read.
      } finally {
        files.set(path, source);
      }
      return source;
    };

    const candidates = new Map<string, Candidate>();
    let excluded = reply.length > MAX_NODES_PER_RESPONSE;
    let remainingSites = MAX_SITES_PER_RESPONSE;
    for (const entry of reply.slice(0, MAX_NODES_PER_RESPONSE)) {
      if (signal.aborted) return;
      const incoming =
        kind === "incoming" ? incomingCall.safeParse(entry).data : undefined;
      const outgoing =
        kind === "outgoing" ? outgoingCall.safeParse(entry).data : undefined;
      const raw = kind === "prepare" ? entry : (incoming?.from ?? outgoing?.to);
      const item = hierarchyItem.safeParse(raw).data;
      if (!item || !containsRange(item.range, item.selectionRange)) {
        excluded = true;
        continue;
      }
      const path = worktreePathForUri(this.cwd, item.uri);
      const external =
        path === undefined && outgoing && this.java
          ? jdtContentsLabel(item.uri)
          : undefined;
      const displayPath = path ?? external;
      if (displayPath === undefined) {
        excluded = true;
        continue;
      }
      const source = path === undefined ? undefined : await sourceFor(path);
      const itemRange = source && alignedRange(source.lines, item.range);
      const selectionRange =
        source && alignedRange(source.lines, item.selectionRange);
      if (path !== undefined && (!itemRange || !selectionRange)) {
        excluded = true;
        continue;
      }
      let serialized: string;
      try {
        serialized = JSON.stringify(raw, orderedFields);
      } catch {
        excluded = true;
        continue;
      }
      // Items with the same cycle key can contain different server data for expansion.
      const previous = candidates.get(serialized);
      const sites: CallHierarchyNode["sites"] = previous?.node.sites ?? [];
      const sitePath = kind === "outgoing" ? parent?.path : path;
      // gopls reports only the declaration name as the item range. Call sites use document coordinates.
      const fromRanges = incoming?.fromRanges ?? outgoing?.fromRanges ?? [];
      if (fromRanges.length > MAX_SITES_PER_NODE) excluded = true;
      if (sitePath !== undefined && fromRanges.length > 0) {
        const callsFrom = await sourceFor(sitePath);
        const knownSites = new Set(
          sites.map(({ target }) => JSON.stringify(target)),
        );
        for (const value of fromRanges.slice(0, MAX_SITES_PER_NODE)) {
          const parsedRange = languageServerRange.safeParse(value).data;
          const range =
            parsedRange &&
            callsFrom &&
            alignedRange(callsFrom.lines, parsedRange);
          if (!range || !callsFrom) {
            excluded = true;
            continue;
          }
          const target = { path: sitePath, range, version: callsFrom.version };
          const siteKey = JSON.stringify(target);
          if (knownSites.has(siteKey)) continue;
          if (remainingSites === 0 || sites.length === MAX_SITES_PER_NODE) {
            excluded = true;
            break;
          }
          knownSites.add(siteKey);
          remainingSites--;
          sites.push({
            target,
            ...preview(callsFrom.lines[range.start.line], range, lineBounds),
          });
        }
      }
      if (previous) continue;
      if (external !== undefined && sites.length === 0) {
        excluded = true;
        continue;
      }
      candidates.set(serialized, {
        key: JSON.stringify([
          path ?? item.uri,
          itemRange ?? item.range,
          item.kind,
        ]),
        node: {
          name: label(item.name),
          ...(item.detail !== undefined && { detail: label(item.detail) }),
          path: displayPath,
          ...(external !== undefined && { external: true }),
          sites,
        },
        item:
          path !== undefined
            ? {
                raw,
                bytes: Buffer.byteLength(serialized),
                path,
                file: source?.file,
                parent,
              }
            : undefined,
      });
    }
    const changedPaths = new Set<string>();
    for (const source of files.values()) {
      if (signal.aborted) return;
      if (source?.file && !(await matchesFile(this.cwd, source.file)))
        changedPaths.add(source.file.path);
    }
    const verified = [...candidates.values()].filter(
      ({ item }) => !item || !changedPaths.has(item.path),
    );
    return {
      candidates: verified,
      excluded: excluded || verified.length !== candidates.size,
    };
  }

  accept({
    candidates,
    excluded,
  }: {
    candidates: Candidate[];
    excluded: boolean;
  }): CallHierarchyResult {
    const items: CallHierarchyNode[] = [];
    for (const { node, key, item } of candidates) {
      if (
        this.displayedNodes >= MAX_NODES_PER_SEARCH ||
        (item && this.itemBytes + item.bytes > MAX_ITEM_BYTES_PER_SEARCH)
      ) {
        if (items.length === 0) return { kind: "limit" };
        excluded = true;
        break;
      }
      const id = randomUUID();
      const existing = this.keys.get(key) ?? randomUUID();
      this.keys.set(key, existing);
      if (item) {
        this.items.set(id, item);
        this.itemBytes += item.bytes;
      }
      this.displayedNodes++;
      items.push({ id, key: existing, ...node });
    }
    return { kind: "calls", items, excluded };
  }
}
