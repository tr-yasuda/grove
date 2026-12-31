import { randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  realpathSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { checkedRegularFile, readCheckedBytes } from "../git/files.ts";
import {
  mavenDependencyTreeSchema,
  parseMavenDependencyTree,
} from "./mavenDependencyTree.ts";

// Each activity page can contain many runs. Never persist or parse a prefix as a full tree.
const MAX_TREE_BYTES = 128 * 1024;
export const mavenDependencyOutputSchema = z.union([
  z.object({
    kind: z.literal("tree"),
    tree: mavenDependencyTreeSchema,
    warning: z.boolean(),
  }),
  z.object({ kind: z.enum(["unavailable", "invalid", "limit"]) }),
]);
type Output = z.infer<typeof mavenDependencyOutputSchema>;

export class MavenDependencyOutput {
  private readonly root = realpathSync(tmpdir());
  private readonly name = "grove-maven-" + randomUUID() + ".txt";
  readonly path = join(this.root, this.name);
  private readonly fd = openSync(this.path, "wx", 0o600);
  private readonly logTail = { stdout: "", stderr: "" };
  private warning = false;
  private sawGoal = false;

  observe(stream: "stdout" | "stderr", chunk: string) {
    const text = stripVTControlCharacters(this.logTail[stream] + chunk);
    this.warning ||= /\[(?:WARN(?:ING)?|ERROR)\]/.test(text);
    this.sawGoal ||= text.includes("dependency:3.10.0:tree");
    this.logTail[stream] = text.slice(-64);
  }

  private owns(stat: { dev: number; ino: number }) {
    const opened = fstatSync(this.fd);
    return opened.dev === stat.dev && opened.ino === stat.ino;
  }

  async read(): Promise<Output> {
    try {
      const file = await checkedRegularFile(this.root, this.name);
      if (!this.owns(file.stat) || file.stat.size === 0)
        return { kind: "unavailable" };
      if (file.stat.size > MAX_TREE_BYTES) return { kind: "limit" };
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        await readCheckedBytes(file),
      );
      const tree = parseMavenDependencyTree(text);
      return tree
        ? { kind: "tree", tree, warning: this.warning || !this.sawGoal }
        : { kind: "invalid" };
    } catch {
      return { kind: "unavailable" };
    }
  }

  close() {
    try {
      const stat = lstatSync(this.path, { throwIfNoEntry: false });
      if (stat && this.owns(stat)) unlinkSync(this.path);
    } finally {
      closeSync(this.fd);
    }
  }
}
