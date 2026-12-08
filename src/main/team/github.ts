// What a command needs from git and GitHub, through the owner's own `git` and `gh`. The app
// never reads a token; it reads labels and bodies, sets one label and marks a PR ready.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";

export interface Issue {
  number: number;
  labels: string[];
  body: string;
}

export interface Hub {
  /** What is missing before a GitHub command may start, or "". */
  /** Whether the folder is a git repository that a checkout can be made from. */
  hasCommit(directory: string): Promise<boolean>;
  missing(directory: string): Promise<string>;
  issue(directory: string, number: number): Promise<Issue>;
  /** The Issue whose body carries this run's line, if one was created. */
  findIssue(directory: string, runId: string): Promise<number | undefined>;
  setReady(directory: string, number: number): Promise<void>;
  /** A detached checkout of the project's current commit at `path`; moves it there when it exists. */
  worktree(directory: string, path: string): Promise<void>;
  removeWorktree(directory: string, path: string): Promise<void>;
}

export const READY = "ready to implement";

/** Runs a program without a shell and resolves its output; rejects with its first error line. */
export type Exec = (program: string, args: string[], cwd: string) => Promise<string>;

/** The real runner. Side effect: runs the program. Test: test/team-commands.test.ts */
export function programRunner(path: () => Promise<string>): Exec {
  return async (program, args, cwd) => {
    const env = { ...process.env, PATH: await path(), GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" };
    return new Promise((resolve, reject) => {
      execFile(program, args, { cwd, env, timeout: 60_000, maxBuffer: 8_000_000, encoding: "utf8" }, (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        reject(new Error(`${program} ${args[0]} failed: ${(stderr || error.message).trim().split("\n")[0]}`));
      });
    });
  };
}

/** The GitHub actions over a runner, so tests use a fake one. Test: test/team-commands.test.ts */
export function hub(run: Exec): Hub {
  const gh = (directory: string, ...args: string[]) => run("gh", args, directory);
  const git = (directory: string, ...args: string[]) => run("git", args, directory);
  const works = async (task: Promise<string>) => task.then(() => true, () => false);

  return {
    async hasCommit(directory) {
      return works(git(directory, "rev-parse", "HEAD"));
    },
    async missing(directory) {
      if (!(await works(git(directory, "rev-parse", "--is-inside-work-tree")))) return "This project folder is not a git repository.";
      if (!(await works(git(directory, "rev-parse", "HEAD")))) return "This git repository has no commit yet.";
      if (!/github\.com[:/]/.test(await git(directory, "remote", "-v"))) return "This repository has no GitHub remote.";
      // Only the exit code is used: the output names the account and is never kept.
      if (!(await works(gh(directory, "auth", "status", "--hostname", "github.com")))) return "gh is not installed or not signed in.";
      return "";
    },
    async issue(directory, number) {
      const data = JSON.parse(await gh(directory, "issue", "view", String(number), "--json", "number,labels,body"));
      return { number: data.number, labels: data.labels.map((l: { name: string }) => l.name), body: String(data.body ?? "") };
    },
    async findIssue(directory, runId) {
      const list = JSON.parse(await gh(directory, "issue", "list", "--state", "all", "--limit", "30", "--json", "number,body"));
      const line = `ai-desktop-run: ${runId}`;
      return list.find((i: { body?: string }) => i.body?.split(/\r?\n/).some((l) => l.trim() === line))?.number;
    },
    async setReady(directory, number) {
      const add = () => gh(directory, "issue", "edit", String(number), "--add-label", READY);
      // The label may not exist in this repository yet.
      await add().catch(async () => {
        await gh(directory, "label", "create", READY, "--color", "0E8A16", "--description", "The specification passed review");
        await add();
      });
      const { labels } = await this.issue(directory, number);
      if (labels.includes("draft")) await gh(directory, "issue", "edit", String(number), "--remove-label", "draft");
    },
    async worktree(directory, path) {
      const head = (await git(directory, "rev-parse", "HEAD")).trim();
      if (existsSync(path)) await git(path, "checkout", "--detach", "--force", head);
      else {
        await git(directory, "worktree", "prune");
        await git(directory, "worktree", "add", "--detach", path, head);
      }
    },
    async removeWorktree(directory, path) {
      if (existsSync(path)) await git(directory, "worktree", "remove", "--force", path);
    },
  };
}
