// Put the page, its style and the two xterm files next to the compiled window script.
import { cpSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const packageDir = (name) => dirname(require.resolve(`${name}/package.json`));
const out = "dist/renderer";

mkdirSync(join(out, "vendor"), { recursive: true });
for (const file of ["index.html", "style.css"]) cpSync(join("src/renderer", file), join(out, file));
cpSync(join(packageDir("@xterm/xterm"), "lib/xterm.js"), join(out, "vendor/xterm.js"));
cpSync(join(packageDir("@xterm/xterm"), "css/xterm.css"), join(out, "vendor/xterm.css"));
cpSync(join(packageDir("@xterm/addon-fit"), "lib/addon-fit.js"), join(out, "vendor/addon-fit.js"));
// Only mermaid's one-file build is used; nothing else of the package is loaded.
cpSync(join(packageDir("mermaid"), "dist/mermaid.min.js"), join(out, "vendor/mermaid.min.js"));
