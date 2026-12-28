import { app, dialog } from "electron";
import { start } from "./desktop.ts";
import {
  DesktopOpenQueue,
  desktopOpenUsage,
  parseDesktopOpen,
} from "./platform/desktopOpen.ts";

async function launch() {
  let request;
  try {
    request = parseDesktopOpen(
      process.argv,
      !!process.defaultApp,
      process.cwd(),
    );
  } catch {
    process.stderr.write(desktopOpenUsage + "\n");
    app.exit(2);
    return;
  }

  if (!app.requestSingleInstanceLock(request ? { open: request } : undefined)) {
    app.exit(0);
    return;
  }

  const desktopOpen = new DesktopOpenQueue();
  if (request) desktopOpen.accept(request);
  const primary: { window?: Awaited<ReturnType<typeof start>> } = {};
  app.on("second-instance", (_event, _argv, _cwd, data) => {
    if (data && typeof data === "object" && "open" in data)
      desktopOpen.accept(data.open);
    const { window } = primary;
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.focus();
      window.webContents.send("desktop-open");
    }
  });
  await app.whenReady();
  primary.window = await start(desktopOpen);
}

void launch().catch((error) => {
  dialog.showErrorBox("Grove を起動できませんでした", String(error));
  app.exit(1);
});
