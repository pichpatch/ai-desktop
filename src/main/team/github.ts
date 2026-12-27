// What a command needs from git and GitHub, through the owner's own `git` and `gh`. The app
// never reads a token; it reads labels and bodies, sets one label and marks a PR ready.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";

export interface Issue {
  number: number;
  labels: string[];
  body: string;
}

export interface Pr {
  number: number;
  /** The branch it was opened from, and the commit it is at. */
  branch: string;
  head: string;
  /** The Issues it closes. */
  closes: number[];
  body?: string;
  files: string[];
  /** From another repository, so the app's agents cannot push to it. */
  fork: boolean;
  merged?: boolean;
  draft: boolean;
}

export interface Hub {
  /** Whether the folder is a git repository that a checkout can be made from. */
  hasCommit(directory: string): Promise<boolean>;
  /** What is missing before a GitHub command may start, or "". */
  missing(directory: string): Promise<string>;
  issue(directory: string, number: number): Promise<Issue>;
  /** The Issue whose body carries this run's line, if one was created. */
  findIssue(directory: string, runId: string): Promise<number | undefined>;
  transition(directory: string, number: number, from: string, to: string): Promise<void>;
  setReady(directory: string, number: number): Promise<void>;
  /** A detached checkout of `ref`, else of the project's current commit, at `path`; moves it there when it exists. */
  worktree(directory: string, path: string, ref?: string): Promise<void>;
  /** A checkout on a new branch from the remote's default branch; kept as it is when it exists. */
  newBranch(directory: string, path: string, branch: string): Promise<void>;
  /** A detached checkout of a PR's branch; kept as it is when it exists. */
  openBranch(directory: string, path: string, branch: string): Promise<void>;
  /** Fetches the branch and says whether the checkout has commits the remote does not. */
  unpushed(path: string, branch: string): Promise<boolean>;
  /** Fast-forward a clean checkout to a head already fetched from its remote branch. */
  syncHead?(path: string, head: string): Promise<void>;
  /** Removes a checkout only when nothing in it is uncommitted. */
  removeIfClean(directory: string, path: string): Promise<boolean>;
  pr(directory: string, number: number): Promise<Pr>;
  defaultBranch(directory: string): Promise<string>;
  findPr(directory: string, runId: string): Promise<number | undefined>;
  markReady(directory: string, number: number): Promise<void>;
  removeWorktree(directory: string, path: string): Promise<void>;
}

export const READY = "ready-to-implement";

/** Runs a program without a shell and resolves its output; rejects with its first error line. */
export type Exec = (program: string, args: string[], cwd: string) => Promise<string>;

/** The real runner. Side effect: runs the program. Test: test/team-commands.test.ts */
export function programRunner(path: () => Promise<string>): Exec {
  return async (program, args, cwd) => {
    const env = { ...process.env, PATH: await path(), GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" };
    return new Promise((resolve, reject) => {
      execFile(program, args, { cwd, env, windowsHide: true, timeout: 60_000, maxBuffer: 8_000_000, encoding: "utf8" }, (error, stdout, stderr) => {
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

  const withLine = (list: { number: number; body?: string }[], runId: string) => {
    const line = `ai-desktop-run: ${runId}`;
    return list.find((i) => i.body?.split(/\r?\n/).some((l) => l.trim() === line))?.number;
  };
  /** A branch name from GitHub is another person's text: it must not read as an option. */
  const safe = (branch: string): string => {
    if (!/^[A-Za-z0-9_][A-Za-z0-9._\/-]*$/.test(branch) || branch.includes("..")) throw new Error(`unusual branch name ${branch}`);
    return branch;
  };
  const fetch = (directory: string, branch: string) => git(directory, "fetch", "--quiet", "origin", safe(branch));
  const add = async (directory: string, ...args: string[]) => {
    await git(directory, "worktree", "prune");
    await git(directory, "worktree", "add", ...args);
  };

  const defaultBranch = async (directory: string): Promise<string> => {
    const data = JSON.parse(await gh(directory, "repo", "view", "--json", "defaultBranchRef"));
    return safe(String(data.defaultBranchRef?.name));
  };

  return {
    defaultBranch,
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
      return withLine(JSON.parse(await gh(directory, "issue", "list", "--state", "all", "--limit", "30", "--json", "number,body")), runId);
    },
    async findPr(directory, runId) {
      return withLine(JSON.parse(await gh(directory, "pr", "list", "--state", "all", "--limit", "30", "--json", "number,body")), runId);
    },
    async pr(directory, number) {
      const fields = "number,headRefName,headRefOid,closingIssuesReferences,files,isCrossRepository,isDraft,body,mergedAt";
      const data = JSON.parse(await gh(directory, "pr", "view", String(number), "--json", fields));
      return {
        number: data.number,
        body: String(data.body ?? ""),
        branch: safe(String(data.headRefName)),
        head: String(data.headRefOid),
        closes: (data.closingIssuesReferences ?? []).map((i: { number: number }) => i.number),
        files: (data.files ?? []).map((f: { path: string }) => f.path),
        fork: !!data.isCrossRepository,
        merged: !!data.mergedAt,
        draft: !!data.isDraft,
      };
    },
    async markReady(directory, number) {
      await gh(directory, "pr", "ready", String(number));
    },
    async transition(directory, number, from, to) {
      const apply = () => gh(directory, "issue", "edit", String(number), "--add-label", to, "--remove-label", from);
      await apply().catch(async () => {
        await gh(directory, "label", "create", to, "--color", "0E8A16");
        await apply();
      });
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
    async worktree(directory, path, ref) {
      const head = ref ?? (await git(directory, "rev-parse", "HEAD")).trim();
      if (!/^[0-9a-f]{7,64}$/.test(head)) throw new Error("unreadable commit id");
      if (existsSync(path)) await git(path, "checkout", "--detach", "--force", head);
      else await add(directory, "--detach", path, head);
    },
    async newBranch(directory, path, branch) {
      if (existsSync(path)) return;
      const base = await defaultBranch(directory);
      await fetch(directory, base);
      // A branch left by a removed checkout is used again.
      const exists = await works(git(directory, "rev-parse", "--verify", `refs/heads/${safe(branch)}`));
      await add(directory, ...(exists ? [path, branch] : ["--no-track", "-b", branch, path, `origin/${base}`]));
    },
    async openBranch(directory, path, branch) {
      if (existsSync(path)) return;
      await fetch(directory, branch);
      await add(directory, "--detach", path, `origin/${branch}`);
    },
    async unpushed(path, branch) {
      await fetch(path, branch).catch(() => {});
      const count = await git(path, "rev-list", "--count", `origin/${safe(branch)}..HEAD`).catch(() => "1");
      return count.trim() !== "0";
    },
    async syncHead(path, head) {
      if (!/^[0-9a-f]{7,64}$/.test(head)) throw new Error("Invalid PR head.");
      // Leftover test output is no reason to stop; git itself refuses to overwrite an untracked file.
      if ((await git(path, "rev-parse", "HEAD")).trim() === head) return;
      if ((await git(path, "status", "--porcelain", "--untracked-files=no")).trim()) throw new Error("Uncommitted work in PR checkout. Check it before continuing.");
      await git(path, "merge", "--ff-only", head);
      if ((await git(path, "rev-parse", "HEAD")).trim() !== head) throw new Error("Checkout differs from PR head.");
    },
    async removeIfClean(directory, path) {
      return !existsSync(path) || works(git(directory, "worktree", "remove", path));
    },
    async removeWorktree(directory, path) {
      if (existsSync(path)) await git(directory, "worktree", "remove", "--force", path);
    },
  };
}
