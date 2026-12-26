export function openApiSharedParameters(
  pathCount: number,
  parameterCount = 100,
) {
  return {
    openapi: "3.1.2",
    paths: Object.fromEntries(
      Array.from({ length: pathCount }, (_, index) => [
        `/items/${index}`,
        { $ref: "#/components/pathItems/shared" },
      ]),
    ),
    components: {
      pathItems: {
        shared: {
          get: {},
          parameters: Array.from({ length: parameterCount }, (_, index) => ({
            in: "query",
            name: `q${index}`,
            required: true,
            schema: { type: "string" },
          })),
        },
      },
    },
  };
}
