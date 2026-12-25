import { build } from "esbuild";
// Prebundle the large Monaco services outside Rollup's module graph.
// Each worker has a distinct entry to keep unused languages out of startup.
await build({
  entryPoints: {
    typescript: "monaco-editor/language/typescript/ts.worker.js",
    css: "monaco-editor/language/css/css.worker.js",
    html: "monaco-editor/language/html/html.worker.js",
    json: "monaco-editor/language/json/json.worker.js",
    sql: "ui/features/preview/query.worker.ts",
  },
  define: { "process.versions.node": "undefined", "process.type": "undefined" },
  external: ["node:fs", "node:crypto"],
  bundle: true,
  minify: true,
  format: "iife",
  outdir: "dist/workers",
  target: "es2022",
});
