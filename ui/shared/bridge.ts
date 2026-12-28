import type { SpringProjectChoice } from "../../src/modules/springInitializr/requests.ts";
import type { Api } from "../../src/service.ts";
import type { VitePreviewApi } from "../../src/modules/vitePreview/contract.ts";
type Calls = Api &
  VitePreviewApi & {
    pluginCatalog: (location: string) => Promise<string>;
    choose: () => string | undefined;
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
      flushDraftStorage?: () => Promise<void>;
      reloadRenderer?: () => Promise<void>;
      invoke: (key: string, ...args: unknown[]) => Promise<unknown>;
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
