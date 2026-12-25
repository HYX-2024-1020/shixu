import { readdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
const { version } = JSON.parse(await readFile("package.json", "utf8"));
let revision = process.env.GITHUB_SHA;
if (!revision) {
  try {
    revision = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
  } catch {
    revision = "unavailable";
  }
}
const buildInfo =
  JSON.stringify(
    { application: "shixu", version, revision, platform: "web" },
    null,
    2,
  ) + "\n";
await writeFile("dist/version.json", buildInfo);
const files = await readdir("dist", { recursive: true, withFileTypes: true });
const assets = files
  .filter((file) => file.isFile())
  .map((file) =>
    `${file.parentPath.replaceAll("\\", "/")}/${file.name}`.replace(
      /^dist\//,
      "",
    ),
  )
  .filter(
    (file) =>
      file !== "sw.js" && !file.startsWith(".") && !file.startsWith("admin-"),
  );
// The shared public template still contains a retired second navigation shell.
// Always fall back to the main shell instead of reviving an older cached entry.
const template = (await readFile("apps/web/public/sw.js", "utf8")).replace(
  /const path = new URL\(request\.url\)\.pathname;\s*const admin = [\s\S]*?: self\.registration\.scope;/,
  "const entry = self.registration.scope;",
);
const hash = createHash("sha256")
  .update(
    assets.join("\n") +
      buildInfo +
      (await readFile("dist/index.html", "utf8")) +
      template,
  )
  .digest("hex")
  .slice(0, 12);
const worker = template
  .replace(/const CACHE = [^;]+;/, `const CACHE = CACHE_PREFIX + "${hash}";`)
  .replace(
    /const PRECACHE = \[[\s\S]*?\];/,
    `const PRECACHE = ${JSON.stringify(["./", ...assets.map((file) => "./" + file)])};`,
  );
await writeFile("dist/sw.js", worker);
console.log(`Offline shell ready: ${assets.length} assets, version ${hash}`);
