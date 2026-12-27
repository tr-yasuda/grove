import { z } from "zod";

const propertyName = z.string().regex(/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/);
const deprecation = z.object({
  level: z.enum(["warning", "error"]).default("warning"),
  reason: z.string().optional(),
  replacement: propertyName.optional(),
  since: z.string().optional(),
});
const property = z.object({
  name: propertyName,
  type: z.string().optional(),
  description: z.string().optional(),
  deprecated: z.boolean().optional(),
  deprecation: deprecation.optional(),
});
const literal = z.union([z.string(), z.boolean()]);
const hintValue = z.object({
  value: z.union([literal, z.array(literal)]),
  description: z.string().optional(),
});
const metadata = z.object({
  properties: z.array(property).optional(),
  hints: z
    .array(
      z.object({
        name: propertyName,
        values: z
          .array(z.unknown())
          .transform((entries) =>
            entries.flatMap((entry) => {
              const parsed = hintValue.safeParse(entry);
              return parsed.success ? [parsed.data] : [];
            }),
          )
          .optional(),
      }),
    )
    .optional(),
  ignored: z
    .object({
      properties: z.array(z.object({ name: propertyName })).optional(),
    })
    .optional(),
});

export type SpringProperty = Omit<z.infer<typeof property>, "deprecated"> & {
  values?: z.infer<typeof hintValue>[];
};
export function collectProperties(
  documents: (z.infer<typeof metadata> & { additional: boolean })[],
) {
  const properties = new Map<string, SpringProperty>();
  const valuesByName = new Map<string, z.infer<typeof hintValue>[]>();
  for (const document of documents) {
    for (const item of document.properties ?? []) {
      const { name, deprecated, deprecation: status, ...fields } = item;
      const previous = properties.get(name);
      const merged = { ...previous, ...fields, name };
      // Additional metadata can adjust documentation and deprecation for a generated property.
      // The annotation processor keeps its inferred type.
      if (document.additional && previous?.type !== undefined)
        merged.type = previous.type;
      if (status) merged.deprecation = status;
      else if (deprecated) merged.deprecation = { level: "warning" };
      properties.set(name, merged);
    }
    for (const hint of document.hints ?? []) {
      if (hint.values) valuesByName.set(hint.name, hint.values);
    }
    for (const { name } of document.ignored?.properties ?? []) {
      properties.delete(name);
      valuesByName.delete(name);
    }
  }

  return [...properties.values()].map((item) => {
    // Credential names can use the same camel case as their binding target.
    const segments = item.name
      .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2");
    if (
      /(?:^|[._-])(?:password|passphrase|secret|token|credentials?|(?:api|access|private)[_-]?key)(?:$|[._-])/i.test(
        segments,
      )
    )
      return item;
    const values = valuesByName.get(item.name);
    return values ? { ...item, values } : item;
  });
}

export function decodeSpringMetadata(content: string) {
  const document: unknown = JSON.parse(
    content.replace(/^\uFEFF/, ""),
    function (
      this: unknown,
      key: string,
      value: unknown,
      context?: { source?: string },
    ) {
      // Property values are ultimately text. Preserve JSON numbers before their JS representation can round them.
      return typeof value === "number" &&
        (key === "value" || Array.isArray(this))
        ? context?.source
        : value;
    },
  );
  return metadata.parse(document);
}
