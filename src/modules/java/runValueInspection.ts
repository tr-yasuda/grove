import {
  MAX_JAVA_VALUE_PAGE_SIZE,
  javaValueOffset,
  javaValueReference,
  type JavaDebugValue,
  type JavaValueInspection,
  type JavaValueView,
} from "./runContract.ts";

const VALUE_INSPECTION_TIMEOUT_MS = 3_000;

export function decodeJavaDebugValue([
  name,
  value,
  reference,
  declaringType,
]: string[]): JavaDebugValue | undefined {
  if (!name || value === undefined || reference === undefined) return;
  const decoded: JavaDebugValue = {
    name: Buffer.from(name, "base64").toString("utf8"),
    value: Buffer.from(value, "base64").toString("utf8"),
  };
  if (declaringType)
    decoded.declaringType = Buffer.from(declaringType, "base64").toString(
      "utf8",
    );
  if (reference === "-") return decoded;
  if (reference === "limit") return { ...decoded, referenceLimited: true };
  const parsed = javaValueReference.safeParse(Number(reference));
  if (parsed.success) return { ...decoded, reference: parsed.data };
}

type PendingInspection = {
  id: string;
  offset: number;
  timeout: ReturnType<typeof setTimeout>;
  resolve: (result: JavaValueInspection) => void;
};

export class JavaValueRequests {
  private sequence = 0;
  private pending?: PendingInspection;
  private readonly onTimeout: () => void;

  constructor(onTimeout: () => void) {
    this.onTimeout = onTimeout;
  }

  inspect(
    send: (command: string) => boolean,
    reference: number,
    offset: number,
    view?: JavaValueView,
  ): Promise<JavaValueInspection> {
    if (this.pending) return Promise.resolve({ kind: "busy" });
    const id = String(++this.sequence);
    return new Promise((resolve) => {
      const command = ["inspect", id, reference, offset];
      if (view) command.push(view);
      if (!send(command.join("\t"))) {
        resolve({ kind: "stale" });
        return;
      }
      // JDI calls block the helper's command reader until the target replies.
      const timeout = setTimeout(() => {
        this.onTimeout();
        this.close();
      }, VALUE_INSPECTION_TIMEOUT_MS);
      this.pending = { id, offset, timeout, resolve };
    });
  }

  reply(fields: string[], listElements = false) {
    const [id, next, ...entries] = fields;
    const pending = this.pending;
    if (!pending || pending.id !== id) return;
    const result = readPage(next, entries, pending.offset);
    if (result.kind === "values" && listElements) result.listElements = true;
    this.finish(result);
  }

  resume() {
    this.pending?.resolve({ kind: "stale" });
  }

  close() {
    this.finish({ kind: "stale" });
  }

  private finish(result: JavaValueInspection) {
    if (!this.pending) return;
    clearTimeout(this.pending.timeout);
    this.pending.resolve(result);
    this.pending = undefined;
  }
}

function readPage(
  next: string,
  entries: string[],
  offset: number,
): JavaValueInspection {
  if (
    entries.length % 4 !== 0 ||
    entries.length > MAX_JAVA_VALUE_PAGE_SIZE * 4 ||
    !next ||
    next === "unavailable"
  )
    return { kind: "unavailable" };
  const values: JavaDebugValue[] = [];
  for (let index = 0; index < entries.length; index += 4) {
    const value = decodeJavaDebugValue(entries.slice(index, index + 4));
    if (!value) return { kind: "unavailable" };
    values.push(value);
  }
  if (next === "-") return { kind: "values", values };
  const parsed = javaValueOffset.safeParse(Number(next));
  if (
    !parsed.success ||
    parsed.data !== offset + MAX_JAVA_VALUE_PAGE_SIZE ||
    values.length !== MAX_JAVA_VALUE_PAGE_SIZE
  )
    return { kind: "unavailable" };
  return { kind: "values", values, nextOffset: parsed.data };
}
