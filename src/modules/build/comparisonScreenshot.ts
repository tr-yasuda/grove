import { z } from "zod";
import type { screenshotStatus } from "../../persistence/comparisonScreenshots.ts";
import { validatePath } from "../git/validation.ts";

export const MAX_COMPARISON_PNG_PIXELS = 12_000_000;
export const MAX_COMPARISON_PNG_SIDE_PIXELS = 8_192;
export const comparisonPngPath = z
  .string()
  .max(1024)
  .regex(/\.png$/i)
  .refine((path) => !/[\\\p{Cc}]/u.test(path))
  .transform((path) => {
    validatePath(path);
    return path;
  });

type ScreenshotStatus = z.infer<typeof screenshotStatus>;
export type ScreenshotRequest = { batch: string; path: string };
export type ScreenshotCapture =
  | { status: "saved"; width: number; height: number; png: Uint8Array }
  | {
      status: Exclude<
        ScreenshotStatus,
        "requested" | "saved" | "expired" | "removed"
      >;
    };
export type ScreenshotOutcome = ScreenshotRequest & {
  capture: ScreenshotCapture;
};
