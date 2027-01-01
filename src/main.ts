import { app, dialog } from "electron";
import { start } from "./desktop.ts";
import {
  DesktopOpenQueue,
  parseDesktopCommand,
} from "./platform/desktopOpen.ts";

async function launch() {
  const command = parseDesktopCommand(
    process.argv,
    !!process.defaultApp,
    process.cwd(),
  );
  if (command && "usage" in command) {
    process.stderr.write(command.usage + "\n");
    app.exit(2);
    return;
  }

  if (!app.requestSingleInstanceLock(command)) {
    app.exit(0);
    return;
  }

  const desktopOpen = new DesktopOpenQueue();
  function acceptCommand(data: unknown) {
    if (!data || typeof data !== "object") return;
    if ("open" in data) desktopOpen.accept(data.open);
    else if ("compare" in data) desktopOpen.acceptComparison(data.compare);
  }
  acceptCommand(command);
  const primary: { window?: Awaited<ReturnType<typeof start>> } = {};
  app.on("second-instance", (_event, _argv, _cwd, data) => {
    acceptCommand(data);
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
