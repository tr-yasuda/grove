import { z } from "zod";
import {
  MAX_RESPONSE_BODY_BYTES,
  unsupportedResponseControls,
} from "./transport.ts";

const MAX_MOCK_PATH_LENGTH = 2_048;
const mockMethods = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;
const originPath = /^\/(?!\/)(?:[a-z0-9._~!$&'()*+,;=:@/-]|%[a-f0-9]{2})*$/i;

export const httpMockResponseSchema = z.strictObject({
  status: z.int().min(200).max(599),
  body: z.string().max(MAX_RESPONSE_BODY_BYTES),
});
export const httpMockRouteSchema = httpMockResponseSchema.extend({
  method: z.enum(mockMethods),
  path: z.string().max(MAX_MOCK_PATH_LENGTH),
});

export type HttpMockResponse = z.infer<typeof httpMockResponseSchema>;
export type HttpMockRoute = z.infer<typeof httpMockRouteSchema>;
export type HttpMock = { id: string; origin: string; route: HttpMockRoute };
export type HttpMockStatus =
  | { kind: "archived" }
  | { kind: "stopped" }
  | { kind: "running"; mock: HttpMock };

export type RejectedMockHeader = "Origin" | "Sec-Fetch-Site";

export function rejectedMockHeader(
  expectedOrigin: string,
  origin: string | undefined,
  fetchSite: string | string[] | undefined,
): RejectedMockHeader | undefined {
  if (origin !== undefined && origin !== expectedOrigin) return "Origin";
  if (fetchSite === "cross-site" || fetchSite === "same-site")
    return "Sec-Fetch-Site";
}

export function validateMockResponse(response: HttpMockResponse) {
  const parsed = httpMockResponseSchema.safeParse(response);
  if (
    !parsed.success ||
    [204, 205, 304].includes(response.status) ||
    Buffer.byteLength(response.body) > MAX_RESPONSE_BODY_BYTES
  )
    throw Error(
      "JSON 本文を返せるステータスと 256 KiB 以内の本文を指定してください。",
    );
  if (
    unsupportedResponseControls.test(response.body) ||
    /[\uD800-\uDFFF]/u.test(response.body)
  )
    throw Error("JSON 文字列の制御文字はエスケープしてください。");
  try {
    JSON.parse(response.body);
  } catch {
    throw Error("応答本文に有効な JSON を指定してください。");
  }
}

export function validateMockRoute(route: unknown) {
  const parsed = httpMockRouteSchema.safeParse(route);
  if (!parsed.success)
    throw Error(
      "メソッド、URL のパス、ステータス、JSON 本文を確認してください。",
    );
  const { path, status, body } = parsed.data;
  if (
    !originPath.test(path) ||
    new URL(`http://127.0.0.1${path}`).pathname !== path
  )
    throw Error("/ から始まる URL のパスを指定してください。");
  validateMockResponse({ status, body });
}
