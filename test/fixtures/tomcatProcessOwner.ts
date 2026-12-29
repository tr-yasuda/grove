import { startTomcatProcess } from "../../src/modules/tomcatWar/process.ts";
import { tomcatWarTarget } from "../../src/modules/tomcatWar/target.ts";

const [worktree, repository, home] = process.argv.slice(2);
const target = await tomcatWarTarget(worktree, "sample.war", home);
const run = startTomcatProcess(target, repository, {
  launched: () => {},
  log: (log) => process.send?.({ log }),
  deployed: () => process.send?.({ ready: true }),
});
void run.completion.then((outcome) => process.send?.({ outcome }));
