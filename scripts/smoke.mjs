// Smoke test of the built app, launched the way Finder launches one (through LaunchServices,
// with a short PATH); on Windows Electron is started directly. It signs in to nothing and sends no prompt.
//
// Run: pnpm smoke [output folder]
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const binary = require("electron");
// Private to you: the terminal screenshot can show your account name.
const out = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "ai-desktop-smoke-")));
mkdirSync(out, { recursive: true, mode: 0o700 });
rmSync(join(out, "result.json"), { force: true });

const script = resolve("scripts/smoke-main.cjs");
const run =
  process.platform === "win32"
    ? spawnSync(binary, [script, out], { stdio: "inherit", timeout: 120_000 })
    : spawnSync("/usr/bin/open", ["-n", "-W", binary.slice(0, binary.indexOf(".app/") + 4), "--args", script, out], {
        env: { HOME: process.env.HOME, USER: process.env.USER },
        stdio: "inherit",
        timeout: 120_000,
      });
if (run.status !== 0) process.exit(run.status ?? 1);

const result = JSON.parse(readFileSync(join(out, "result.json"), "utf8"));
const running = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
result.leftAfterQuit = (result.openAtQuit ?? []).filter(running).length;
if (result.leftAfterQuit) result.failed.push("no CLI left running after quit");
console.log(JSON.stringify(result, null, 2));
console.log(`Screenshots in ${out}`);
process.exit(result.failed.length ? 1 : 0);
