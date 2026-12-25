import { launchChromium } from "./chromium.ts";
// Run with CHROMIUM=/path/to/chromium node test/search-scale.ts after building.
// Real renderer and search worker. The in-page bridge supplies synthetic rows,
// excluding disk enumeration, SQLite and Electron IPC from these timings.
import assert from "node:assert/strict";
import { logger } from "../src/platform/logger.ts";

const counts = { Session: 100, File: 100000, History: 10000 };
type Kind = keyof typeof counts;
const kinds: Kind[] = ["Session", "File", "History"];
const terms = {
  Session: ["請求照合", "InvoiceReview", "請照", "IvRw"],
  File: ["月次売上", "SalesReport", "月売", "SlRp"],
  History: ["支払記録", "PaymentRecord", "支記", "PyRc"],
};
const trials = 100;
const labels = { Session: "セッション", File: "ファイル", History: "会話履歴" };
const browser = await launchChromium();
try {
  const page = await browser.newPage({
    viewport: { width: 1536, height: 960 },
  });
  page.setDefaultTimeout(10000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(
    ({ counts, terms }) => {
      const label = (kind: Kind, i: number) =>
        terms[kind][i % 2] + String(i).padStart(5, "0");
      const sessions = Array.from({ length: counts.Session }, (_, i) => ({
        id: String(i),
        name: label("Session", i),
        repo: "/projects/ledger",
        cwd: "/trees/" + i,
        base: "a".repeat(40),
        state: "ready",
        archived: 0,
      }));
      const files = Array.from(
        { length: counts.File },
        (_, i) =>
          "src/group" + Math.floor(i / 100) + "/" + label("File", i) + ".ts",
      );
      const history = Array.from({ length: counts.History }, (_, i) => ({
        seq: i + 1,
        // The last history hit must leave the last selected session.
        sid: String((i + 1) % counts.Session),
        kind: "user",
        time: Date.now(),
        text: label("History", i),
      })).reverse();
      window.grove = {
        on: () => () => {},
        async invoke(key, id, seq) {
          switch (key) {
            case "list":
              return sessions;
            case "history":
              return Number(id) === history.length
                ? []
                : history.filter((event) => event.seq > Number(id ?? 0));
            case "detail": {
              const entry = seq
                ? history[history.length - Number(seq)]
                : undefined;
              if (seq && entry?.sid !== id)
                throw Error("History selection belongs to another session");
              return {
                events: entry ? [entry] : [],
                points: [],
                asks: [],
                notes: [],
              };
            }
            case "inspect":
              return {
                files,
                branches: ["main"],
                trees: [],
                branch: "main",
                head: sessions[0].base,
                rev: sessions[0].base,
              };
            case "changes":
            case "pendingSessions":
              return [];
            case "terminal":
            case "terminalDrained":
            case "input":
              return;
            case "read":
              return "// " + seq;
            case "indentation":
              return { tabSize: 2, insertSpaces: true };
            default:
              throw Error("Unexpected bridge call " + key);
          }
        },
      };
      document.addEventListener(
        "keyup",
        (event) => {
          if (event.key === "Shift")
            performance.mark("shift", { startTime: event.timeStamp });
        },
        true,
      );
      document.addEventListener(
        "input",
        (event) => {
          if (
            event.target instanceof HTMLInputElement &&
            event.target.dataset.testid === "search"
          )
            performance.mark("query", { startTime: event.timeStamp });
        },
        true,
      );
    },
    { counts, terms },
  );
  await page.goto(
    new URL(
      "../" + (process.env.SEARCH_DIST ?? "dist") + "/index.html",
      import.meta.url,
    ).href,
  );
  await page.locator("footer").filter({ hasText: "/trees/0" }).waitFor();
  const samples: { kind: Kind; input: number; shift: number }[] = [];
  for (let round = 0; round < trials; round++) {
    for (const kind of kinds) {
      const i = Math.round((round * (counts[kind] - 1)) / (trials - 1));
      const digits = String(i).padStart(5, "0");
      const query = terms[kind][2 + (i % 2)] + digits;
      const name = terms[kind][i % 2] + digits;
      const title =
        kind === "File"
          ? "src/group" + Math.floor(i / 100) + "/" + name + ".ts"
          : name;
      await page.keyboard.press("Shift");
      await page.keyboard.press("Shift");
      try {
        await page.waitForFunction(() =>
          document.activeElement?.matches('[data-testid="search"]'),
        );
      } catch (error) {
        logger.info(
          "Search did not receive focus",
          kind,
          round,
          errors,
          await page.evaluate(() => ({
            focused: document.activeElement?.outerHTML.slice(0, 100),
            shifts: performance
              .getEntriesByName("shift")
              .slice(-2)
              .map((mark) => mark.startTime),
            palette: !!document.querySelector(".palette"),
          })),
        );
        throw error;
      }
      await page.keyboard.insertText(query);
      const result = await page.evaluate(
        async ({ query, title, label }) => {
          const start = (mark: string) =>
            performance.getEntriesByName(mark).at(-1)!.startTime;
          const input = start("query");
          const shift = start("shift");
          while (performance.now() - input < 5000) {
            await new Promise(requestAnimationFrame);
            const field = document.querySelector<HTMLInputElement>(
              '[data-testid="search"]',
            );
            const option = document.querySelector<HTMLButtonElement>(
              "[role=listbox][aria-busy=false] [role=option][aria-selected=true]",
            );
            if (
              field &&
              field === document.activeElement &&
              field.value === query &&
              option &&
              field.getAttribute("aria-activedescendant") === option.id &&
              !option.disabled &&
              option.getClientRects().length
            ) {
              if (
                option !==
                  document.querySelector("[role=listbox] [role=option]") ||
                option.getAttribute("aria-posinset") !== "1" ||
                option.querySelector("span")?.textContent !== title ||
                option.querySelector("small")?.textContent !== label
              )
                throw Error(query + " selected " + option.textContent);
              const now = performance.now();
              return { input: now - input, shift: now - shift };
            }
          }
          throw Error(
            "Expected " +
              title +
              ", found " +
              document.querySelector(".palette")?.textContent,
          );
        },
        { query, title, label: labels[kind] },
      );
      samples.push({ kind, ...result });
      if (round === trials - 1) {
        await page.keyboard.press("Enter");
        if (kind === "Session")
          await page
            .locator("footer")
            .filter({ hasText: "/trees/" + i })
            .waitFor();
        if (kind === "History") {
          await page
            .locator("footer")
            .filter({ hasText: "/trees/0" })
            .waitFor();
          await page.locator(".activity").filter({ hasText: title }).waitFor();
        }
        if (kind === "File")
          await page
            .locator(".gc-host .view-line")
            .first()
            .filter({ hasText: name })
            .waitFor();
      } else await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="search"]'),
      );
    }
  }
  assert(
    page
      .workers()
      .some((searchWorker) => searchWorker.url().includes("search.worker")),
  );
  assert.deepEqual(errors, []);
  logger.info("Chromium", browser.version(), counts, "cold", samples[0]);
  const failures: string[] = [];
  for (const kind of [...kinds, "all"]) {
    const rows = samples.filter(
      (sample) => kind === "all" || sample.kind === kind,
    );
    for (const key of ["input", "shift"] as const) {
      const times = rows.map((sample) => sample[key]).sort((a, b) => a - b);
      const p95 = times[Math.ceil(times.length * 0.95) - 1];
      logger.info(kind, key, {
        n: times.length,
        p95: p95.toFixed(1),
        max: times.at(-1)?.toFixed(1),
      });
      if (p95 > 300) failures.push(kind + " " + key + " " + p95);
    }
  }
  assert.deepEqual(failures, [], "p95 exceeded 300 ms: " + failures.join(", "));
} finally {
  await browser.close();
}
