// node-pty 1.1.0 publishes its macOS spawn-helper without the execute bit, which makes
// every spawn fail with "posix_spawnp failed".
import { chmodSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = dirname(require.resolve("node-pty/package.json"));
for (const arch of ["darwin-arm64", "darwin-x64"]) {
  const helper = join(root, "prebuilds", arch, "spawn-helper");
  if (existsSync(helper)) chmodSync(helper, 0o755);
}
