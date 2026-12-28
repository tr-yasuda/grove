import { z } from "zod";

const PROFILE_KEY = "grove.copyrightProfiles";
const MAX_PROFILES = 32;
export const MAX_COPYRIGHT_PROFILE_NAME = 80;
export const MAX_COPYRIGHT_NOTICE_LENGTH = 4_096;

const profileSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(MAX_COPYRIGHT_PROFILE_NAME)
    .refine((name) => name.trim() === name),
  notice: z
    .string()
    .max(MAX_COPYRIGHT_NOTICE_LENGTH)
    .refine((text) => Boolean(text.trim())),
  previous: z.string().max(MAX_COPYRIGHT_NOTICE_LENGTH),
});
const profilesSchema = z
  .array(profileSchema)
  .max(MAX_PROFILES)
  .refine((all) => new Set(all.map(({ name }) => name)).size === all.length);

export type CopyrightProfile = z.infer<typeof profileSchema>;

export function loadCopyrightProfiles(): CopyrightProfile[] {
  return profilesSchema.parse(
    JSON.parse(localStorage.getItem(PROFILE_KEY) ?? "[]"),
  );
}

export function saveCopyrightProfiles(
  expected: CopyrightProfile[],
  next: CopyrightProfile[],
) {
  if (JSON.stringify(loadCopyrightProfiles()) !== JSON.stringify(expected))
    return "changed";
  if (next.length > MAX_PROFILES) return "full";
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profilesSchema.parse(next)));
  return "saved";
}
