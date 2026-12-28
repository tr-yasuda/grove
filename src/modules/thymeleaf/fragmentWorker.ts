import { parentPort } from "node:worker_threads";
import { findThymeleafFragment } from "./fragmentNavigation.ts";
import type { ThymeleafFragmentRequest } from "./fragmentTask.ts";

const requests = parentPort;
if (!requests)
  throw Error("Thymeleaf のテンプレートは Worker で解析してください。");
requests.once(
  "message",
  async ({
    cwd,
    session,
    path,
    version,
    line,
    column,
  }: ThymeleafFragmentRequest) => {
    requests.postMessage(
      await findThymeleafFragment(cwd, session, path, version, line, column),
    );
  },
);
