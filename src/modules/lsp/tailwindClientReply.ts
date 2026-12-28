import { z } from "zod";

const configurationRequest = z.object({
  items: z
    .array(
      z.object({
        scopeUri: z.string().max(16_384).optional(),
        section: z.string().max(128).optional(),
      }),
    )
    .max(16),
});

const emptyRegistration = z.object({ registrations: z.tuple([]) }).strict();

export function tailwindClientReply(
  rootUri: string,
  stylesheet: string,
  method: string,
  params: unknown,
) {
  // Tailwind 0.16 waits for an empty registration even without dynamic capabilities.
  if (
    method === "client/registerCapability" &&
    emptyRegistration.safeParse(params).success
  )
    return { result: null };
  if (method !== "workspace/configuration") return;
  const request = configurationRequest.safeParse(params);
  if (!request.success) return;
  return {
    result: request.data.items.map(({ scopeUri, section }) =>
      (scopeUri === undefined || scopeUri === rootUri) &&
      section === "tailwindCSS"
        ? { experimental: { configFile: stylesheet } }
        : null,
    ),
  };
}
