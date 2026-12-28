import { EventEmitter } from "node:events";
import { vi } from "vitest";

type BrowserRequest = { url: string; resourceType: string; id: number };
type PreviewHeaders = Record<string, string>;
export type HeaderDecision = {
  requestHeaders?: PreviewHeaders;
  cancel?: boolean;
};
export const browser = {
  load: vi.fn(async (_url: string) => {}),
  show: vi.fn(),
  destroyed: vi.fn(),
  contents: vi.fn<(contents: EventEmitter) => void>(),
  debugger: vi.fn<(details: EventEmitter) => void>(),
  debugCommand: vi.fn<
    (method: string, parameters?: object) => Promise<unknown>
  >(async () => undefined),
  storage: vi.fn<(storage: EventEmitter) => void>(),
  permissionCheck: vi.fn<(handler: () => boolean) => void>(),
  permissionRequest:
    vi.fn<
      (
        handler: (
          contents: object,
          permission: string,
          reply: (allowed: boolean) => void,
        ) => void,
      ) => void
    >(),
  devicePermission: vi.fn<(handler: () => boolean) => void>(),
  windowOpen: vi.fn<(handler: () => { action: string }) => void>(),
  responseHeaders: vi.fn<
    (
      handler: (
        request: BrowserRequest & {
          statusCode: number;
          responseHeaders?: Record<string, string[]>;
        },
        reply: (decision: {
          cancel?: boolean;
          responseHeaders?: Record<string, string[]>;
        }) => void,
      ) => void,
    ) => void
  >(),
  windowOptions: vi.fn(),
  beforeRequest:
    vi.fn<
      (
        handler: (
          request: BrowserRequest,
          reply: (result: { cancel: boolean }) => void,
        ) => void,
      ) => void
    >(),
  beforeHeaders:
    vi.fn<
      (
        handler: (
          request: BrowserRequest & { requestHeaders: PreviewHeaders },
          reply: (result: HeaderDecision) => void,
        ) => void,
      ) => void
    >(),
  completed:
    vi.fn<
      (
        handler: (request: BrowserRequest & { statusCode: number }) => void,
      ) => void
    >(),
  reload: vi.fn(),
  clearData: vi.fn(async () => {}),
  clearAuthCache: vi.fn(async () => {}),
  closeConnections: vi.fn(async () => {}),
  setProxy: vi.fn(async () => {}),
};

export function mockVitePreviewElectron() {
  const storage = Object.assign(new EventEmitter(), {
    setPermissionCheckHandler(handler: () => boolean) {
      browser.storage(storage);
      browser.permissionCheck(handler);
    },
    setPermissionRequestHandler: browser.permissionRequest,
    setDevicePermissionHandler: browser.devicePermission,
    webRequest: {
      onBeforeRequest: browser.beforeRequest,
      onBeforeSendHeaders: browser.beforeHeaders,
      onHeadersReceived: browser.responseHeaders,
      onCompleted: browser.completed,
    },
    setProxy: browser.setProxy,
    closeAllConnections: browser.closeConnections,
    clearData: browser.clearData,
    clearAuthCache: browser.clearAuthCache,
  });
  return {
    session: { fromPartition: () => storage },
    BrowserWindow: class extends EventEmitter {
      private destroyed = false;
      webContents = Object.assign(new EventEmitter(), {
        setWebRTCIPHandlingPolicy: vi.fn(),
        setWindowOpenHandler: browser.windowOpen,
        debugger: Object.assign(new EventEmitter(), {
          attach: vi.fn(),
          sendCommand: browser.debugCommand,
        }),
        getURL: () => browser.load.mock.lastCall?.[0] ?? "",
        reloadIgnoringCache: browser.reload,
      });
      setMenu = vi.fn();
      focus = vi.fn();
      show = browser.show;
      loadURL = browser.load;
      isDestroyed() {
        return this.destroyed;
      }
      destroy() {
        this.destroyed = true;
        browser.destroyed();
        this.emit("closed");
      }
      constructor(options: unknown) {
        super();
        browser.windowOptions(options);
        browser.contents(this.webContents);
        browser.debugger(this.webContents.debugger);
      }
    },
  };
}
