import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  analyzeArchitecture,
  extractSpecifiers,
  findCycles,
} from "./check-architecture.mjs";

const repoRoot = resolve(import.meta.dirname, "../..");

test("extractSpecifiers parses static ESM imports, re-exports, dynamic imports and require", () => {
  const sample = `
    // import "./commented.mjs";
    /* require("./block-commented.js"); */
    import a from "./a.mjs";
    export { b } from "../domain/b.mjs";
    const c = require("./c.cjs");
    const d = import("./d.mjs");
    import ext from "node:fs";
  `;
  assert.deepEqual(extractSpecifiers(sample), [
    "./a.mjs",
    "../domain/b.mjs",
    "./d.mjs",
    "./c.cjs",
  ]);
});

test("analyzeArchitecture detects forbidden layer edges and circular imports in a synthetic repo", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "shixu-arch-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const rel of [
    "packages/contracts",
    "packages/domain",
    "apps/server/reading",
    "apps/web/src",
    "apps/desktop",
    "apps/miniprogram/lib",
  ])
    mkdirSync(join(dir, rel), { recursive: true });

  writeFileSync(
    join(dir, "packages/contracts/index.mjs"),
    `import "../domain/rule.mjs";\n`,
  );
  writeFileSync(
    join(dir, "packages/domain/rule.mjs"),
    `import "../../apps/web/src/ui.ts";\n`,
  );
  writeFileSync(join(dir, "apps/web/src/ui.ts"), `export const x = 1;\n`);
  writeFileSync(
    join(dir, "apps/server/reading/a.mjs"),
    `import "./b.mjs";\n`,
  );
  writeFileSync(
    join(dir, "apps/server/reading/b.mjs"),
    `import "./a.mjs";\n`,
  );
  writeFileSync(
    join(dir, "apps/desktop/bridge.cjs"),
    `require("../miniprogram/lib/sync.js");\n`,
  );
  writeFileSync(
    join(dir, "apps/miniprogram/lib/sync.js"),
    `module.exports = {};\n`,
  );

  const report = analyzeArchitecture(dir);
  assert.equal(report.cleanPackages, false);
  assert.equal(report.cleanAll, false);
  assert.equal(report.packageViolations.length, 2);
  assert.equal(report.appViolations.length, 1);
  assert.equal(report.appViolations[0].fromLayer, "apps/desktop");
  assert.equal(report.appViolations[0].toLayer, "apps/miniprogram");
  assert.equal(report.allCycles.length, 1);
  assert.deepEqual(report.allCycles[0], [
    "apps/server/reading/a.mjs",
    "apps/server/reading/b.mjs",
    "apps/server/reading/a.mjs",
  ]);
});

test("real repository packages/* strictly obey unidirectional layering with zero cycles", () => {
  const report = analyzeArchitecture(repoRoot);
  assert.deepEqual(report.packageViolations, []);
  assert.deepEqual(report.packageCycles, []);
  assert.equal(report.cleanPackages, true);
  assert.ok(report.packageFiles >= 20);
  // Confirms the scanner detects the known legacy reading/material.mjs cycles before Wave 4/5 rewiring.
  assert.ok(
    report.allCycles.some((cycle) =>
      cycle.includes("apps/server/reading/material.mjs"),
    ),
  );
});

test("findCycles ignores acyclic DAGs", () => {
  const dag = new Map([
    ["a", ["b", "c"]],
    ["b", ["d"]],
    ["c", ["d"]],
    ["d", []],
  ]);
  assert.deepEqual(findCycles(dag), []);
});
