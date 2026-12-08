// AC-29, the one real handoff run. THIS USES SUBSCRIPTION QUOTA.
// pm (OpenCode) gives dev (Claude) a small task, a fake limit stops dev halfway, and the app
// moves dev to Codex. Agents run with every permission, in a throwaway git folder.
//
// Run: pnpm build && node scripts/handoff-run.cjs <skills folder> <empty work folder>
const { execFileSync, spawnSync } = require("node:child_process");
const { mkdirSync, readFileSync, readdirSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { Team } = require("../dist/main/engine.js");
const { realDeps } = require("../dist/main/runtime.js");
const { Store } = require("../dist/main/store.js");

const [skills, work] = process.argv.slice(2).map((path) => resolve(path));
const repo = join(work, "repo");
mkdirSync(repo, { recursive: true });
writeFileSync(
  join(repo, "math.test.js"),
  `const test = require("node:test");
const assert = require("node:assert");
test("add", () => assert.strictEqual(require("./add.js")(2, 3), 5));
test("mul", () => assert.strictEqual(require("./mul.js")(2, 3), 6));
test("sub", () => assert.strictEqual(require("./sub.js")(5, 3), 2));
`,
);
const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=run", "-c", "user.email=run@localhost", ...args]);
git("init", "-q", "-b", "work");
git("add", ".");
git("commit", "-qm", "failing tests");

const store = new Store(join(work, "data"));
store.setSkillsFolder(skills);
const project = store.createProject("Handoff run", repo, "A throwaway folder. Do not push or open anything.");
const session = store.projects()[0].sessions[0].id;

const real = realDeps(() => {});
let files = 0;
let fired = false;
const started = [];
const team = new Team(store, {
  ...real,
  start: async (request, onEvent) => {
    started.push(`${request.role} on ${request.cli} ${request.model}`);
    console.log(`> ${started.at(-1)}`);
    const faked = !fired && request.role === "dev" && request.cli === "claude";
    let handle;
    handle = await real.start(request, (event) => {
      onEvent(event);
      // The second file: the first one is already written, so the task is half done.
      if (faked && event.kind === "file" && ++files === 2) {
        fired = true;
        void handle.stop();
      }
    });
    return { ...handle, done: handle.done.then((outcome) => (faked && fired ? { limit: {} } : outcome)) };
  },
});

const task =
  "Have dev finish this: make `node --test` pass in this folder by writing add.js, mul.js and sub.js, " +
  "each exporting one function. Write them one at a time with your file tool. Change nothing else.";

team.send(project, session, task).then(() => {
  const dir = store.session(project, session).dir;
  console.log(readFileSync(join(dir, "conversation.yaml"), "utf8"));
  console.log("Runs:", started);
  console.log("Fake limit fired:", fired);
  console.log("Files:", readdirSync(repo).filter((name) => name !== ".git"));
  console.log("Run state:", team.view(project, session).run.status);
  const tests = spawnSync(process.execPath, ["--test"], { cwd: repo, encoding: "utf8" });
  console.log(tests.stdout);
  console.log(tests.status === 0 ? "TESTS PASS" : "TESTS FAIL");
  process.exit(fired && tests.status === 0 ? 0 : 1);
});
