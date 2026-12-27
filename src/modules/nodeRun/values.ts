import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { NodeProperties } from "./contract.ts";
import type { InspectorConnection } from "./inspectorConnection.ts";
import { MAX_NODE_VALUE_TEXT_UNITS } from "./readerInNode.ts";

const MAX_PROPERTIES = 60;

const readerObject = z.object({
  result: z.object({ type: z.literal("function"), objectId: z.string() }),
  exceptionDetails: z.undefined().optional(),
});

const propertiesReply = z.object({
  result: z.object({
    value: z.object({
      properties: z
        .array(
          z.object({
            name: z.string().max(MAX_NODE_VALUE_TEXT_UNITS),
            value: z.string().max(MAX_NODE_VALUE_TEXT_UNITS),
            reference: z.int().nonnegative().optional(),
            unavailable: z
              .enum([
                "proxy",
                "accessor",
                "growableBuffer",
                "indexedLimit",
                "lazyStack",
                "referenceLimit",
                "unreadable",
              ])
              .optional(),
          }),
        )
        .max(MAX_PROPERTIES),
      truncated: z.boolean(),
      unavailable: z.enum(["indexedLimit", "readFailed"]).optional(),
    }),
  }),
  exceptionDetails: z.undefined().optional(),
});

type FrameReferences = {
  index: number;
  handles: Map<number, string>;
  references: Map<string, number>;
};

export function readerObjectId(response: unknown) {
  return readerObject.parse(response).result.objectId;
}

export class PausedNodeValues {
  private readonly connection: InspectorConnection;
  private readonly factory: string;
  private readonly objectGroup: string;
  private frame?: FrameReferences;
  private reader?: Promise<string>;
  private disposed = false;

  constructor(
    connection: InspectorConnection,
    factory: string,
    pauseId: string,
  ) {
    this.connection = connection;
    this.factory = factory;
    this.objectGroup = `grove-pause-${pauseId}`;
  }

  selectFrame(index: number): FrameReferences {
    const frame = {
      index,
      handles: new Map<number, string>(),
      references: new Map<string, number>(),
    };
    this.frame = frame;
    return frame;
  }

  scope(frame: FrameReferences, objectId: string, limit: number) {
    return this.read(frame, [{ objectId }, { value: 0 }, { value: limit }]);
  }

  expand(index: number, handle: string) {
    const frame = this.frame;
    if (frame?.index !== index) return;
    const reference = frame.references.get(handle);
    if (reference === undefined) return;
    return this.read(frame, [
      { value: null },
      { value: reference },
      { value: MAX_PROPERTIES },
    ]);
  }

  private async read(
    frame: FrameReferences,
    readerArguments: ({ objectId: string } | { value: number | null })[],
  ): Promise<NodeProperties | undefined> {
    if (!this.isCurrent(frame)) return;
    this.reader ??= this.connection
      .request("Runtime.callFunctionOn", {
        objectId: this.factory,
        functionDeclaration: "function () { return this(); }",
        objectGroup: this.objectGroup,
        silent: true,
      })
      .then(readerObjectId);
    const reader = await this.reader;
    if (!this.isCurrent(frame)) return;
    const response = await this.connection.request("Runtime.callFunctionOn", {
      objectId: reader,
      functionDeclaration:
        "function (scope, reference, limit) { return this(scope, reference, limit); }",
      arguments: readerArguments,
      returnByValue: true,
      silent: true,
    });
    if (!this.isCurrent(frame)) return;
    const { properties, ...state } =
      propertiesReply.parse(response).result.value;
    const { handles, references } = frame;
    return {
      ...state,
      properties: properties.map(({ reference, ...property }) => {
        if (reference === undefined) return property;
        let handle = handles.get(reference);
        if (!handle) {
          handle = randomUUID();
          handles.set(reference, handle);
          references.set(handle, reference);
        }
        return { ...property, handle };
      }),
    };
  }

  private isCurrent(frame: FrameReferences) {
    return !this.disposed && this.frame === frame;
  }

  dispose() {
    this.disposed = true;
    this.frame = undefined;
    if (this.reader)
      void this.connection
        .request("Runtime.releaseObjectGroup", {
          objectGroup: this.objectGroup,
        })
        .catch(() => {});
  }
}
