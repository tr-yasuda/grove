import { once } from "node:events";
import { normalize } from "node:path";
import { z } from "zod";

const PROJECT_INITIALIZATION_TIMEOUT_MS = 8_000;
const tailwindV4 = z.string().regex(/^4\.\d+\.\d+(?:[-+].+)?$/);
const projectDetails = z.object({
  config: z.string().max(4096),
  tailwind: z.object({
    version: tailwindV4,
    isDefaultVersion: z.literal(false),
  }),
});
const activeProject = z.object({ version: tailwindV4 });

export function activeTailwindV4Project(reply: unknown) {
  return activeProject.safeParse(reply).success;
}

export class TailwindReadiness {
  private readonly events = new EventTarget();
  private readonly stylesheet: string;
  private generation = new AbortController();
  private projectMatches = false;
  private initialized = false;
  private documentReopenReserved = false;

  constructor(stylesheet: string) {
    this.stylesheet = stylesheet;
  }

  notification(method: string, params: unknown) {
    if (method === "@/tailwindCSS/projectDetails") {
      const details = projectDetails.safeParse(params);
      this.projectMatches =
        details.success && normalize(details.data.config) === this.stylesheet;
      this.initialized = false;
      this.invalidateGeneration();
    } else if (
      method === "@/tailwindCSS/projectInitialized" ||
      method === "@/tailwindCSS/projectReloaded"
    ) {
      if (method === "@/tailwindCSS/projectReloaded" && this.initialized)
        this.invalidateGeneration();
      this.initialized = true;
      this.events.dispatchEvent(new Event("initialized"));
    } else if (
      method === "@/tailwindCSS/projectReset" ||
      method === "@/tailwindCSS/projectsDestroyed"
    ) {
      this.initialized = false;
      if (method === "@/tailwindCSS/projectsDestroyed")
        this.projectMatches = false;
      this.invalidateGeneration();
    }
  }

  private invalidateGeneration() {
    this.generation.abort();
    this.generation = new AbortController();
    this.documentReopenReserved = false;
  }

  reserveDocumentReopen() {
    if (!this.projectMatches || this.initialized || this.documentReopenReserved)
      return;
    this.documentReopenReserved = true;
    return this.generation.signal;
  }

  canReopenDocument(reservation: AbortSignal) {
    return this.generation.signal === reservation && !this.initialized;
  }

  async wait(signal: AbortSignal) {
    if (!this.initialized) {
      try {
        await once(this.events, "initialized", {
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(PROJECT_INITIALIZATION_TIMEOUT_MS),
          ]),
        });
      } catch {
        return;
      }
    }
    if (this.initialized && this.projectMatches) return this.generation.signal;
  }
}
