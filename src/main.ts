import { app, dialog } from "electron";
import { start } from "./desktop.ts";

void app
  .whenReady()
  .then(async () => {
    await start();
  })
  .catch((e) => {
    dialog.showErrorBox("Grove を起動できませんでした", String(e));
    app.exit(1);
  });
