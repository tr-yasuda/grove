import type { FolderApi } from "../../src/modules/folderComparison/contract.ts";
import type { SpringProjectChoice } from "../../src/modules/springInitializr/requests.ts";
import type { DesktopOpenTarget } from "../../src/platform/desktopOpen.ts";
import type { TextMateBundleSource } from "../../src/modules/textMate/bundle.ts";
import type { Api } from "../../src/service.ts";
import type { VitePreviewApi } from "../../src/modules/vitePreview/contract.ts";
type Calls = Api &
  FolderApi &
  VitePreviewApi & {
    takeDesktopOpen: () => Promise<DesktopOpenTarget | undefined>;
    discardDesktopOpen: () => void;
    pluginCatalog: (location: string) => Promise<string>;
    choose: () => string | undefined;
    renderMarkdownPdf: (html: string) => Promise<Uint8Array>;
    chooseTextMateBundle: () => Promise<TextMateBundleSource | undefined>;
    chooseSpringProjectParent: () => SpringProjectChoice | undefined;
    terminal: (
      id: string,
      x: number,
      y: number,
      resizeOnly?: boolean,
      consumer?: string,
    ) => void;
    input: (id: string, text: string) => void;
    terminalDrained: (id: string, token: string) => void;
  };
declare global {
  interface Window {
    grove: {
      selectedBinaryVersion?: (file: File) => Promise<string | undefined>;
      flushDraftStorage?: () => Promise<void>;
      reloadRenderer?: () => Promise<void>;
      invoke: (key: string, ...args: unknown[]) => Promise<unknown>;
      onDesktopOpen?: (callback: () => void) => () => void;
      on: (
        cb: (id: string, data?: string, drainToken?: string) => void,
      ) => () => void;
    };
  }
}
export function call<K extends keyof Calls>(
  key: K,
  ...args: Parameters<Calls[K]>
) {
  return window.grove.invoke(key, ...args) as Promise<
    Awaited<ReturnType<Calls[K]>>
  >;
}
export type Meta = Awaited<ReturnType<Api["inspect"]>>;
export type Change = Awaited<ReturnType<Api["changes"]>>[number];

export async function selectedBinaryVersion(file: File) {
  return window.grove.selectedBinaryVersion?.(file);
}
