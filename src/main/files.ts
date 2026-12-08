// The app's YAML files: private to the owner, and never left half written.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parse, stringify } from "yaml";

/** Makes a folder only the owner can open. Side effect: creates folders. Test: test/store.test.ts */
export function privateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

/**
 * Writes through a temporary file and a rename, so a crash leaves the old file or the new one.
 * Side effect: creates or replaces the file, readable by the owner only. Test: test/store.test.ts
 */
export function writeText(file: string, text: string): void {
  privateDir(dirname(file));
  const next = `${file}.tmp`;
  writeFileSync(next, text, { mode: 0o600 });
  renameSync(next, file);
}

/** Writes a value as YAML. Side effect: as writeText. Test: test/store.test.ts */
export function writeYaml(file: string, value: unknown): void {
  writeText(file, stringify(value, { lineWidth: 0 }));
}

/** The value in a YAML file, or `fallback` when there is no file. A broken file throws. Test: test/store.test.ts */
export function readYaml<T>(file: string, fallback: T): T {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error: any) {
    if (error?.code === "ENOENT") return fallback;
    throw error;
  }
  return (parse(text) ?? fallback) as T;
}
