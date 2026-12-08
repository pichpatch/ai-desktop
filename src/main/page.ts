import { fileURLToPath } from "node:url";

/**
 * Whether a frame address is our own page. Paths are compared, not addresses, because the
 * two sides can encode special characters differently. Test: test/main.test.ts
 */
export function isOwnPage(url: string | undefined, page: string): boolean {
  if (!url) return false;
  try {
    return fileURLToPath(url) === page;
  } catch {
    return false;
  }
}
