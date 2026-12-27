import { relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Whether a frame address is our own page. Paths are compared, not addresses, because the
 * two sides can encode special characters differently. Test: test/main.test.ts
 */
export function isOwnPage(url: string | undefined, page: string): boolean {
  if (!url) return false;
  try {
    // "" for the same file; on Windows also when only the case of the letters differs.
    return relative(fileURLToPath(url), page) === "";
  } catch {
    return false;
  }
}

/** A web address the app may hand to your browser: http or https, and no name or password in it. Test: test/main.test.ts */
export function webAddress(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.username && !parsed.password ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}
