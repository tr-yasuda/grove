import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { app } from "electron";
import { loadTestApp } from "./loadTestApp.mjs";

const tmp = process.env.GROVE_BENCH;
assert(tmp);
const { start, logger } = await loadTestApp(
  pathToFileURL(join(process.env.BENCH_ROOT, "out/desktop.js")),
);
app.setPath("userData", join(tmp, "profile"));
const file = join(tmp, "result.json"),
  first = process.env.BENCH_PHASE === "first";
const samples = first ? {} : JSON.parse(readFileSync(file, "utf8"));
function add(key, x) {
  const value = Math.round(x * 10) / 10;
  samples[key] ??= [];
  samples[key].push(value);
  logger.error(key, value);
}
void app
  .whenReady()
  .then(async () => {
    const win = await start(),
      wc = win.webContents;
    const js = (expr) => wc.executeJavaScript(expr, true);
    const rpc = (...args) =>
      js(`window.grove.invoke(...${JSON.stringify(args)})`);
    async function wait(expr, limit = 30000) {
      const ready = await js(
        `new Promise(resolve=>{const t=performance.now();function tick(){if(${expr})return requestAnimationFrame(()=>resolve(true));if(performance.now()-t>${limit})return resolve(false);requestAnimationFrame(tick)}tick()})`,
      );
      if (!ready)
        throw Error(
          `timeout ${expr} ${await js("document.body.innerText.slice(0,1000)")}`,
        );
    }
    const diff = (name) =>
      `document.querySelector('.modified .view-lines')?.textContent.includes('${name}')`;
    // Observe the app shell, avoiding Monaco's frequent inner DOM updates.
    await js(`{
      const errors = window.benchErrors = new Set();
      window.addEventListener("unhandledrejection", e => errors.add(String(e.reason?.stack ?? e.reason)));
      const observer = new MutationObserver(check);
      function check() {
        for (const node of document.querySelectorAll("#root, main, dialog")) {
          observer.observe(node, { childList: true });
        }
        const toast = document.querySelector(".toast");
        if (toast) errors.add(toast.textContent);
      }
      check();
    }`);
    async function assertClean() {
      const errors = await js("Array.from(window.benchErrors)");
      assert.deepEqual(
        errors,
        [],
        `Unexpected toast or unhandled rejection: ${errors.join("\n")}`,
      );
    }
    const startAt = Number(process.env.BENCH_T0);
    await wait("document.querySelector('.sessions button')");
    add(first ? "firstFrame" : "reopenFrame", Date.now() - startAt);
    await wait(diff("Alpha"));
    add(first ? "firstDiff" : "reopenDiff", Date.now() - startAt);
    await assertClean();
    if (first) {
      writeFileSync(file, JSON.stringify(samples));
      win.close();
      return;
    }
    const sessions = await rpc("list");
    const elapsed = (t) => performance.now() - t;
    const key = (keyCode) => {
      for (const type of ["keyDown", "keyUp"])
        wc.sendInputEvent({ type, keyCode });
    };
    const memory = (label) => {
      const processes = app.getAppMetrics();
      add(
        label,
        processes.reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024,
      );
      add(
        `${label}Renderer`,
        processes
          .filter((p) => p.type === "Tab")
          .reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024,
      );
    };
    const cpu = () =>
      app
        .getAppMetrics()
        .reduce((n, p) => n + p.cpu.cumulativeCPUUsage * 1000, 0);
    await js(
      `window.benchLong=[];if(PerformanceObserver.supportedEntryTypes.includes('longtask')){window.benchObserver=new PerformanceObserver(entries=>window.benchLong.push(...entries.getEntries().map(e=>e.duration)));window.benchObserver.observe({type:'longtask'})}`,
    );
    await sleep(500);
    memory("startMB");
    const idle = cpu(),
      idleT = performance.now();
    await sleep(2500);
    add("idleCorePct", (100 * (cpu() - idle)) / elapsed(idleT));
    async function search(query = "entry98", prefix = "", timing) {
      win.focus();
      await js("document.querySelector('.sessions .selected').focus()");
      let t = performance.now();
      if (timing) timing.shiftMs = t;
      key("Shift");
      key("Shift");
      try {
        await wait(
          "document.querySelector('[data-testid=search]')===document.activeElement",
          1500,
        );
      } catch {
        const active = await js(
          "({focused:document.activeElement?.outerHTML.slice(0,150),dialog:document.querySelector('dialog')?.outerHTML.slice(0,160),search:!!document.querySelector('[data-testid=search]')})",
        );
        logger.error("unfocused", active);
        add(`${prefix}miss`, elapsed(t));
        if (active.search)
          await js("document.querySelector('[data-testid=search]').focus()");
        else {
          key("Shift");
          key("Shift");
        }
        await wait(
          "document.querySelector('[data-testid=search]')===document.activeElement",
          1500,
        );
      }
      add(`${prefix}open`, elapsed(t));
      t = performance.now();
      if (timing) timing.inputStartMs = t;
      for (const letter of query) await wc.insertText(letter);
      const inputMs = elapsed(t);
      if (timing) timing.inputEndMs = t + inputMs;
      const expectedMatch = query.startsWith("history")
        ? `startsWith('${query} ')`
        : `endsWith('/${query}.ts')`;
      await wait(
        `document.querySelector('[data-testid=search]')?.value==='${query}' && document.querySelector('.results .selected span')?.textContent.${expectedMatch} && !document.querySelector('.results[aria-busy=true]')`,
      );
      const totalMs = elapsed(t);
      if (timing) timing.resultsMs = t + totalMs;
      add(`${prefix}typed`, totalMs);
      add(`${prefix}input`, inputMs);
      add(`${prefix}results`, totalMs - inputMs);
      key("Escape");
      await wait("!document.querySelector('.palette')");
    }
    async function change(name, prefix = "") {
      const t = performance.now();
      await js(
        `[...document.querySelectorAll('.sessions button')].find(e=>e.textContent.includes('${name}')).click()`,
      );
      await wait(
        `document.querySelector('.sessions .selected')?.textContent.includes('${name}')`,
      );
      add(`${prefix}selection`, elapsed(t));
      await wait(diff(name));
      add(`${prefix}switchDiff`, elapsed(t));
    }
    for (let n = 0; n < 6; n++) await search();
    for (let n = 0; n < 3; n++) await search("history9999", "history");
    if (process.env.BENCH_SEARCH_ONLY === "1") {
      memory("afterSearchMB");
      await assertClean();
      writeFileSync(
        file,
        JSON.stringify({ ...samples, electron: process.versions.electron }),
      );
      win.close();
      return;
    }
    for (let n = 0; n < 4; n++) await change(n % 2 ? "Alpha" : "Bravo");
    for (let n = 0; n < 3; n++) {
      const t = performance.now();
      await js(`document.querySelector('[title="large.ts"]').click()`);
      await wait(
        "document.querySelector('.gc-bar')?.textContent.includes('100')",
      );
      add("diff50k", elapsed(t));
      // A cached count alone does not guarantee the requested code is visible.
      await wait(
        `Array.from(document.querySelectorAll('.modified .view-line')).some(line=>line.textContent.replace(/\\s+/g,'').includes('value${Number(process.env.BENCH_FIRST_CHANGE)}=-${Number(process.env.BENCH_FIRST_CHANGE)};'))`,
      );
      add("diff50kVisible", elapsed(t));
      await js(`document.querySelector('[title="active.ts"]').click()`);
      await wait(diff("Alpha"));
    }
    await assertClean();
    const measureBusy = process.env.BENCH_BUSY === "1";
    const startBusySearchTiming = measureBusy
      ? (await import("./performance/busySearchTiming.ts"))
          .startBusySearchTiming
      : undefined;
    const parallelStart = performance.now();
    await Promise.all(sessions.map((s) => rpc("run", s.id, "release-perf")));
    for (let n = 0; n < 50; n++) {
      const running = (await rpc("list")).filter((s) => s.state === "running");
      if (running.length === 4) break;
      await sleep(40);
    }
    assert.equal(
      (await rpc("list")).filter((s) => s.state === "running").length,
      4,
    );
    await wait(
      "document.querySelector('.stream')?.textContent.includes('stream20 ' )",
    );
    const busyTrials = measureBusy
      ? Number(process.env.BENCH_PARALLEL_TRIALS)
      : 3;
    const busySearchTiming = startBusySearchTiming?.(js);
    const busy = cpu(),
      busyT = performance.now();
    try {
      for (let trial = 0; trial < busyTrials; trial++) {
        const timing = busySearchTiming
          ? busySearchTiming.startTrial(trial + 1)
          : undefined;
        try {
          await search(
            measureBusy
              ? "entry" +
                  (Number(process.env.BENCH_FIRST_PARALLEL_FILE) + trial)
              : "entry98",
            "busy",
            timing,
          );
          if (measureBusy)
            assert.equal(
              (await rpc("list")).filter(
                (session) => session.state === "running",
              ).length,
              4,
              "All four streams must remain active throughout the sample",
            );
        } finally {
          if (timing) timing.endMs = performance.now();
        }
      }
      memory("busyMB");
      void busySearchTiming?.stop();
      while ((await rpc("list")).some((s) => s.state === "running")) {
        if (elapsed(parallelStart) > 30000)
          throw Error("Parallel runs timed out");
        await sleep(200);
      }
      const completed = await rpc("list");
      assert(
        completed.every((s) => s.state === "completed"),
        JSON.stringify(completed),
      );
      add("busyCorePct", (100 * (cpu() - busy)) / elapsed(busyT));
      add("parallelMs", elapsed(parallelStart));
    } finally {
      if (busySearchTiming) {
        for (const timing of await busySearchTiming.finish()) {
          logger.error(
            "busyTiming",
            JSON.stringify(timing, (_, value) =>
              typeof value === "number" ? Math.round(value * 10) / 10 : value,
            ),
          );
        }
      }
    }
    await sleep(400);
    await assertClean();
    const cycles = Number(process.env.BENCH_CYCLES);
    const intervalMs = Number(process.env.BENCH_INTERVAL_MS);
    const extended = process.env.BENCH_SOAK === "1" || intervalMs > 0;
    samples.intervalMs = intervalMs;
    // Separate retained renderer JS from process working sets. The inspector
    // is local to the benchmark process and is never enabled in the application.
    async function retained() {
      await wc.debugger.sendCommand("HeapProfiler.collectGarbage");
      const heap = await wc.debugger.sendCommand("Runtime.getHeapUsage");
      const dom = await wc.debugger.sendCommand("Memory.getDOMCounters");
      add("retainedMB", heap.usedSize / 1048576);
      add("retainedNodes", dom.nodes);
      add("retainedListeners", dom.jsEventListeners);
    }
    const profilePath = process.env.BENCH_PROFILE;
    if (extended || profilePath) wc.debugger.attach();
    if (profilePath) {
      await wc.debugger.sendCommand("Profiler.enable");
      await wc.debugger.sendCommand("Profiler.start");
    }
    const forceRefresh = process.env.BENCH_REFRESH === "1";
    samples.forceRefresh = forceRefresh;
    const variedQueries = process.env.BENCH_VARIED === "1";
    samples.variedQueries = variedQueries;
    // All generated names contain an unpadded decimal suffix.
    const FIRST_THREE_DIGIT_FILE = 100;
    if (variedQueries)
      assert(
        Number(process.env.BENCH_FILES ?? 10000) >=
          FIRST_THREE_DIGIT_FILE + cycles,
        "BENCH_VARIED needs a distinct file for each query",
      );
    const trend = performance.now();
    for (let n = 0; n < cycles; n++) {
      if (extended && n % 20 === 0) await retained();
      if (n % 5 === 0) memory("soakMB");
      // Optional stress run. Always request a fresh snapshot even when a
      // cached immutable preview would coalesce a short session visit.
      if (forceRefresh)
        await js(
          "document.querySelector('aside .tabs button:last-child').click()",
        );
      await search(
        variedQueries ? `entry${FIRST_THREE_DIGIT_FILE + n}` : "entry98",
        "soak",
      );
      await change(n % 2 ? "Alpha" : "Bravo", "soak");
      if (intervalMs) {
        const remaining = (n + 1) * intervalMs - elapsed(trend);
        if (remaining > 0) await sleep(remaining);
      }
    }
    await sleep(1000);
    if (extended) {
      await retained();
    }
    if (profilePath) {
      const { profile } = await wc.debugger.sendCommand("Profiler.stop");
      writeFileSync(profilePath, JSON.stringify(profile));
    }
    if (extended || profilePath) wc.debugger.detach();
    memory("soakMB");
    add("soakMs", elapsed(trend));
    const long = await js("window.benchObserver?window.benchLong:null");
    if (long) {
      add("longTasks", long.length);
      add("maxLongMs", Math.max(0, ...long));
    }
    // After measuring, ensure the first cached render is revalidated.
    const inactive = sessions.find((s) => s.name === "Bravo");
    assert.equal(dirname(inactive.cwd), join(tmp, "trees"));
    writeFileSync(
      join(inactive.cwd, "active.ts"),
      "export const UpdatedBravo = true;\n",
    );
    const refresh = performance.now();
    await change("Bravo", "revalidate");
    await wait(diff("UpdatedBravo"));
    add("updatedDiff", elapsed(refresh));
    await assertClean();
    writeFileSync(
      file,
      JSON.stringify({ ...samples, electron: process.versions.electron }),
    );
    win.close();
  })
  .catch((e) => {
    logger.error(e);
    app.exit(1);
  });
