// Builds the standalone single-file game at ../index.html from client/src.
// The Muse server save (@hatch/space-sdk) is shimmed: progress is kept in
// browser localStorage instead, so index.html plays offline with no server.
//
// Needs Bun and the client dependencies (react, react-dom,
// @tanstack/react-query, tailwindcss, bun-plugin-tailwind) in node_modules.
// Inside Muse those are already installed for the space; point DEPS_DIR at
// that folder if this repo's own node_modules is absent:
//   DEPS_DIR=/path/to/space bun scripts/build-standalone.mjs
import { mkdirSync, readFileSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEPS = process.env.DEPS_DIR || ROOT;
const tmp = join(ROOT, ".standalone-build");
mkdirSync(tmp, { recursive: true });
if (!existsSync(join(tmp, "node_modules"))) {
  symlinkSync(join(DEPS, "node_modules"), join(tmp, "node_modules"), "dir");
}
const tailwind = (await import(join(DEPS, "node_modules/bun-plugin-tailwind/index.js"))).default;

const css = readFileSync(join(ROOT, "client/src/theme.css"), "utf8")
  + `\n@source "${join(ROOT, "client/src")}";\n`;
writeFileSync(join(tmp, "theme.css"), css);
writeFileSync(join(tmp, "entry.tsx"), `
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from ${JSON.stringify(join(ROOT, "client/src/App.tsx"))};
import "./theme.css";
const qc = new QueryClient();
createRoot(document.getElementById("root")).render(
  <StrictMode><QueryClientProvider client={qc}><App /></QueryClientProvider></StrictMode>);
`);

const shims = {
  name: "standalone-shims",
  setup(build) {
    build.onResolve({ filter: /^@hatch\/space-sdk\/client$/ }, () => ({ path: "sdk", namespace: "shim" }));
    build.onResolve({ filter: /^\.\/api$/ }, () => ({ path: "api", namespace: "shim" }));
    build.onResolve(
      { filter: /^(react|react\/jsx-runtime|react-dom(\/client)?|@tanstack\/react-query|scheduler)$/ },
      (args) => ({ path: Bun.resolveSync(args.path, DEPS) }),
    );
    build.onLoad({ filter: /.*/, namespace: "shim" }, (args) => ({
      loader: "js",
      contents: args.path === "sdk"
        ? `export const SafeAreaTopScrim = () => null;
           export const spaceQueryClient = null;
           export const createActionClient = () => ({});`
        : `const KEY = "waterputer-progress";
           export const api = {
             async getProgress() { try { const v = localStorage.getItem(KEY); return { progress: v ? JSON.parse(v) : null }; } catch { return { progress: null }; } },
             async saveProgress(p) { try { localStorage.setItem(KEY, JSON.stringify(p)); } catch {} return { ok: true }; },
             async resetProgress() { try { localStorage.removeItem(KEY); } catch {} return { ok: true }; },
           };`,
    }));
  },
};

const result = await Bun.build({
  entrypoints: [join(tmp, "entry.tsx")],
  outdir: join(tmp, "out"),
  minify: true,
  target: "browser",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [shims, tailwind],
});
if (!result.success) { for (const log of result.logs) console.error(log); process.exit(1); }

const js = readFileSync(join(tmp, "out/entry.js"), "utf8").replaceAll("</script", "<\\/script");
const styles = readFileSync(join(tmp, "out/entry.css"), "utf8");
writeFileSync(join(ROOT, "index.html"), `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no" />
<meta name="color-scheme" content="light dark" />
<link rel="icon" href="data:," />
<title>Waterputer</title>
<!-- Standalone build: everything inline, works offline. Progress saves in browser localStorage. Rebuild with scripts/build-standalone.mjs -->
<style>${styles}</style>
</head>
<body>
<div id="root"></div>
<script>${js}</script>
</body>
</html>
`);
console.log("Wrote index.html");
