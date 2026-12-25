import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const CODE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx"]);
const IGNORE_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "release",
  "test-results",
  "playwright-report",
  "generated-native",
  "generated-webp",
  "generated-pdf-visual",
]);

const PACKAGE_ALLOWED = {
  "packages/design-tokens": new Set([]),
  "packages/contracts": new Set([]),
  "packages/shared": new Set(["packages/contracts"]),
  "packages/domain": new Set(["packages/contracts", "packages/shared"]),
  "packages/sync-core": new Set([
    "packages/contracts",
    "packages/domain",
    "packages/shared",
  ]),
  "packages/reading-core": new Set([
    "packages/contracts",
    "packages/domain",
    "packages/shared",
  ]),
  "packages/client-core": new Set([
    "packages/contracts",
    "packages/domain",
    "packages/sync-core",
    "packages/reading-core",
    "packages/shared",
  ]),
};

const APP_FORBIDDEN = {
  "apps/server": new Set(["apps/web", "apps/desktop", "apps/miniprogram"]),
  "apps/desktop": new Set(["apps/miniprogram", "apps/server"]),
  "apps/miniprogram": new Set(["apps/web", "apps/desktop", "apps/server"]),
  "apps/web": new Set(["apps/desktop", "apps/miniprogram", "apps/server"]),
};

const toPosix = (p) => p.replaceAll("\\", "/");

export function layerOf(relPosix) {
  const parts = relPosix.split("/");
  if (parts.length < 2) return null;
  if (parts[0] === "packages" || parts[0] === "apps") {
    return `${parts[0]}/${parts[1]}`;
  }
  return null;
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

export function extractSpecifiers(source) {
  const clean = stripComments(source);
  const found = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const regex of patterns) {
    for (const match of clean.matchAll(regex)) {
      const spec = match[1];
      if (spec.startsWith(".")) found.push(spec);
    }
  }
  return found;
}

function collectFiles(rootDir, currentDir = rootDir, out = []) {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(rootDir, full, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name);
      if (
        CODE_EXTENSIONS.has(ext) &&
        !entry.name.endsWith(".d.ts") &&
        !entry.name.endsWith(".d.mts")
      ) {
        out.push(toPosix(path.relative(rootDir, full)));
      }
    }
  }
  return out;
}

function resolveRelative(rootDir, fromRel, specifier, fileSet) {
  const baseDir = path.posix.dirname(fromRel);
  const raw = path.posix.normalize(path.posix.join(baseDir, specifier));
  const candidates = [
    raw,
    `${raw}.ts`,
    `${raw}.tsx`,
    `${raw}.mjs`,
    `${raw}.js`,
    `${raw}.cjs`,
    `${raw}/index.ts`,
    `${raw}/index.tsx`,
    `${raw}/index.mjs`,
    `${raw}/index.js`,
  ];
  for (const candidate of candidates) {
    if (fileSet.has(candidate)) return candidate;
  }
  // Handle TS importing `.js` or `.mjs` for a `.ts` source file or existing path on disk
  if (raw.endsWith(".js") && fileSet.has(raw.slice(0, -3) + ".ts"))
    return raw.slice(0, -3) + ".ts";
  const abs = path.join(rootDir, raw);
  try {
    if (statSync(abs).isFile()) return raw;
  } catch {}
  return null;
}

export function findCycles(graph) {
  const state = new Map(); // 0=unvisited, 1=visiting, 2=done
  const stack = [];
  const cycles = [];
  const seenKeys = new Set();

  function dfs(node) {
    state.set(node, 1);
    stack.push(node);
    for (const next of graph.get(node) || []) {
      const st = state.get(next) || 0;
      if (st === 1) {
        const idx = stack.indexOf(next);
        const cycle = [...stack.slice(idx), next];
        const canonical = [...cycle.slice(0, -1)].sort().join("|");
        if (!seenKeys.has(canonical)) {
          seenKeys.add(canonical);
          cycles.push(cycle);
        }
      } else if (st === 0 && graph.has(next)) {
        dfs(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const node of [...graph.keys()].sort()) {
    if (!state.get(node)) dfs(node);
  }
  return cycles;
}

export function analyzeArchitecture(rootDir) {
  const files = collectFiles(rootDir).filter(
    (f) =>
      (f.startsWith("packages/") || f.startsWith("apps/")) &&
      !f.includes("/generated/") &&
      !f.includes(".test."),
  );
  const fileSet = new Set(files);
  const graph = new Map();
  const packageGraph = new Map();
  const layerViolations = [];

  for (const file of files) {
    const source = readFileSync(path.join(rootDir, file), "utf8");
    const fromLayer = layerOf(file);
    const deps = [];
    for (const spec of extractSpecifiers(source)) {
      const target = resolveRelative(rootDir, file, spec, fileSet);
      if (!target) continue;
      deps.push(target);
      const toLayer = layerOf(target);
      if (!fromLayer || !toLayer || fromLayer === toLayer) continue;

      if (fromLayer.startsWith("packages/")) {
        const allowed = PACKAGE_ALLOWED[fromLayer];
        if (!allowed || !allowed.has(toLayer)) {
          layerViolations.push({
            from: file,
            to: target,
            fromLayer,
            toLayer,
            scope: "packages",
            reason: `${fromLayer} cannot depend on ${toLayer}`,
          });
        }
      } else if (APP_FORBIDDEN[fromLayer]?.has(toLayer)) {
        layerViolations.push({
          from: file,
          to: target,
          fromLayer,
          toLayer,
          scope: "apps",
          reason: `${fromLayer} cannot depend on ${toLayer}`,
        });
      }
    }
    graph.set(file, [...new Set(deps)].sort());
    if (file.startsWith("packages/")) {
      packageGraph.set(
        file,
        [...new Set(deps.filter((d) => d.startsWith("packages/")))].sort(),
      );
    }
  }

  const allCycles = findCycles(graph);
  const packageCycles = findCycles(packageGraph);
  const packageViolations = layerViolations.filter(
    (v) => v.scope === "packages",
  );
  const appViolations = layerViolations.filter((v) => v.scope === "apps");

  return {
    scannedFiles: files.length,
    packageFiles: packageGraph.size,
    packageViolations,
    packageCycles,
    appViolations,
    allCycles,
    cleanPackages:
      packageViolations.length === 0 && packageCycles.length === 0,
    cleanAll: layerViolations.length === 0 && allCycles.length === 0,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const strict = process.argv.includes("--strict");
  const strictPackages = process.argv.includes("--strict-packages");
  const report = analyzeArchitecture(root);
  console.log(JSON.stringify(report, null, 2));
  if (strict && !report.cleanAll) process.exitCode = 1;
  else if (strictPackages && !report.cleanPackages) process.exitCode = 1;
}
