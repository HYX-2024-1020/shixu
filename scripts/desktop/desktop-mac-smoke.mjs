import { _electron as electron } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const executablePath = process.env.SHIXU_PACKAGED_EXE;
assert.equal(process.platform, "darwin");
assert.ok(executablePath, "Set SHIXU_PACKAGED_EXE to the executable in 拾序.app");

const contents = path.resolve(path.dirname(executablePath), "..");
const bundledFiles = (await readdir(contents, {
  recursive: true,
  withFileTypes: true,
})).filter((entry) => entry.isFile()).map((entry) =>
  path.join(entry.parentPath, entry.name),
);
const machArch = { arm64: "arm64", x64: "x86_64" }[process.arch];
assert.ok(machArch, "Run this test with native Node.js on the matching Mac");
const fileTypes = execFileSync("/usr/bin/file", ["-0", "-0", ...bundledFiles], {
  encoding: "utf8",
}).split("\0");
assert.equal(fileTypes.length, 2 * bundledFiles.length + 1);
for (let index = 0; index < fileTypes.length - 1; index += 2) {
  const [file, type] = [fileTypes[index], fileTypes[index + 1]];
  if (type.startsWith("Mach-O"))
    execFileSync("/usr/bin/lipo", [file, "-verify_arch", machArch]);
}

const profile = await mkdtemp(path.join(tmpdir(), "shixu-mac-test-"));
const env = { ...process.env, SHIXU_DATA_DIR: profile };
delete env.ELECTRON_RUN_AS_NODE;
let application;
try {
  application = await electron.launch({ executablePath, env });
  const page = await application.firstWindow();
  await page.getByRole("textbox", { name: "往桶里放入内容" }).waitFor();
  assert.equal(page.url(), "shixu://app/");
  assert.equal(await page.evaluate(() => window.desktop.platform), "darwin");
  assert.equal(await application.evaluate(() => process.arch), process.arch);

  const { labels, resources } = await application.evaluate(({ app, Menu }) => {
    if (!app.isPackaged) throw new Error("Expected a packaged application");
    return {
      labels: Menu.getApplicationMenu().items.map((item) => item.label),
      resources: process.getBuiltinModule("fs").readdirSync(app.getAppPath()).sort(),
    };
  });
  assert.deepEqual(labels, ["拾序", "文件", "编辑", "窗口"]);
  assert.deepEqual(resources, ["LICENSE", "apps", "dist", "node_modules", "package.json"]);
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].close(),
  );
  assert.equal(await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].isVisible(),
  ), false);
  await application.evaluate(({ app }) => { app.emit("activate"); });
  assert.equal(await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].isVisible(),
  ), true);

  const zip = zipSync({ "mac-archive.txt": strToU8("拾序 Mac 合成压缩包") });
  const result = await page.evaluate(async (bytes) => {
    const files = await window.desktop.archive(new Uint8Array(bytes), "zip");
    return files.map((file) => ({
      name: file.name,
      text: file.bytes ? new TextDecoder().decode(file.bytes) : file.error,
    }));
  }, [...zip]);
  assert.deepEqual(result, [{ name: "mac-archive.txt", text: "拾序 Mac 合成压缩包" }]);
  assert.equal((await page.evaluate(() => window.desktop.update("status"))).phase, "unavailable");
  console.log("PASS: packaged Mac startup, native menu, Dock activation handler and bundled 7-Zip.");
} finally {
  try {
    await application?.close();
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
