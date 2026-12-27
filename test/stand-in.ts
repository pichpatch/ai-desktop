// Stand-in programs written as shell scripts, which run on macOS and on Windows (with Git's shell).
import { execFileSync } from "node:child_process";
import { chmodSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const WINDOWS = process.platform === "win32";

/** A POSIX shell; on Windows the one that comes with Git. */
export const SH = WINDOWS ? resolve(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "../../../bin/sh.exe") : "/bin/sh";

/**
 * Writes the program `name` into `dir` and returns what `findBinary` gives for it. On Windows it
 * is installed as npm does it: a `.cmd` file that starts a script with node.
 */
export function standIn(dir: string, name: string, script: string): string {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  if (!WINDOWS) {
    chmodSync(file, 0o755);
    return file;
  }
  const run = `require("node:child_process").spawnSync(${JSON.stringify(SH)}, [${JSON.stringify(file)}, ...process.argv.slice(2)], { stdio: "inherit" }).status ?? 1`;
  writeFileSync(`${file}.js`, `process.exitCode = ${run};\n`);
  writeFileSync(`${file}.cmd`, `@ECHO off\r\n"%_prog%"  "%dp0%\\${name}.js" %*\r\n`);
  return `${file}.js`;
}

/** A link to a folder; Windows lets everyone make only this kind. */
export const linkFolder = (target: string, path: string) => symlinkSync(target, path, "junction");

/** Whether this user may link files, which Windows allows only in developer mode. */
export function canLinkFiles(dir: string): boolean {
  try {
    writeFileSync(join(dir, "link-target"), "");
    symlinkSync(join(dir, "link-target"), join(dir, "link-try"));
    return true;
  } catch {
    return false;
  }
}
