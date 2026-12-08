"""Step 0 spikes: tiny real runs of one CLI. THIS USES SUBSCRIPTION QUOTA.

Run: python3 -I spikes/run_spikes.py <claude|codex|opencode|agy> <empty work folder>

Each CLI runs with all permissions skipped, in a throwaway git folder, with a second
"session" folder outside it. API-key variables are never passed to the child.
Claude makes 4 runs (conversation as separate blocks, then as one block); the others 2.
A failed run stops the rest for that CLI.

The throwaway folder is NOT a sandbox: with permissions skipped, a CLI can do anything
your user account can. Run this only when you accept that.
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

CLI, WORK = sys.argv[1], Path(sys.argv[2]).resolve()
HOME = os.environ["HOME"]
# A clean environment, like an app opened from Finder: no keys, no parent-session variables.
ENV = {k: os.environ[k] for k in ("HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG") if k in os.environ}
ENV["PATH"] = f"/opt/homebrew/bin:{HOME}/.local/bin:{HOME}/.opencode/bin:/usr/bin:/bin:/usr/sbin:/sbin"
ENV["TERM"] = "dumb"

repo, session, out = WORK / CLI / "repo", WORK / CLI / "session", WORK / CLI / "out"
for folder in (repo, session, out):
    folder.mkdir(parents=True, exist_ok=True)
if not (repo / ".git").exists():
    (repo / "README.md").write_text("Throwaway folder for a CLI test.\n")
    for args in (["init", "-q"], ["add", "."],
                 ["-c", "user.name=spike", "-c", "user.email=spike@localhost", "commit", "-qm", "init"]):
        subprocess.run(["git", "-C", str(repo), *args], check=True)
(session / "note.txt").write_text(f"token-{CLI}-7391\n")
role = out / "role.md"
role.write_text("You are `dev` in a test harness. Do exactly what the last message asks, with no extra work.\n")


def history(seed, count=40):
    """Dummy conversation, about 3,000 tokens, as separate unchanging pieces."""
    return [f"[{seed} message {i}] pm: item {i} of the {seed} backlog covers screen {i % 7}, "
            f"rule {i * 13 % 101} and open point {i * 29 % 97}. user: noted, keep rule {i * 13 % 101} "
            f"and revisit point {i * 29 % 97} after the next build of module {i * 7 % 53}.\n"
            for i in range(count)]


TASK = (f"new request: read the file {session}/note.txt, write the same text to "
        f"{session}/result.txt, then reply with DONE and that text. Change nothing else.\n")
NEXT = ["pm: the token file was copied.\n", "new request: reply with the single word OK. Use no tools.\n"]


def run(name, argv, stdin=None):
    started = time.time()
    done = subprocess.run(argv, input=stdin, capture_output=True, text=True,
                          env=ENV, cwd=repo, timeout=420)
    (out / f"{name}.stdout").write_text(done.stdout)
    (out / f"{name}.stderr").write_text(done.stderr)
    print(f"{name}: exit={done.returncode} seconds={time.time() - started:.0f} lines={len(done.stdout.splitlines())}")
    if done.returncode != 0 or not done.stdout.strip():
        print(done.stderr[-1500:] or done.stdout[-1500:])
        sys.exit(f"{name} failed; stopping {CLI}")


def claude(name, blocks):
    message = {"type": "user", "message": {"role": "user",
               "content": [{"type": "text", "text": b} for b in blocks]}}
    run(name, ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json",
               "--verbose", "--model", "haiku", "--add-dir", str(session),
               "--append-system-prompt-file", str(role), "--no-session-persistence",
               "--dangerously-skip-permissions"], json.dumps(message) + "\n")


def text(pieces):
    return role.read_text() + "\n" + "".join(pieces)


if CLI == "claude":
    first, second = history("alpha"), history("bravo")
    claude("blocks-1", first + [TASK])
    claude("blocks-2", first + NEXT)
    claude("single-1", ["".join(second + [TASK])])
    claude("single-2", ["".join(second + NEXT)])
else:
    pieces = history(CLI)
    for name, prompt in (("run-1", text(pieces + [TASK])), ("run-2", text(pieces + NEXT))):
        if CLI == "codex":
            run(name, ["codex", "exec", "--json", "-C", str(repo), "-m", "gpt-6-luna",
                       "-c", 'model_reasoning_effort="low"', "--add-dir", str(session),
                       "--dangerously-bypass-approvals-and-sandbox", "-"], prompt)
        elif CLI == "opencode":
            run(name, ["opencode", "run", "--format", "json", "--dir", str(repo),
                       "-m", "opencode-go/deepseek-v4.1-flash", "--auto", prompt], "")
        elif CLI == "agy":
            run(name, ["agy", "--output-format", "stream-json", "--model", "gemini-4-hydrogen-low",
                       "--add-dir", str(session), "--dangerously-skip-permissions", "-p", prompt], "")
        else:
            sys.exit("unknown CLI")

result = session / "result.txt"
print("session file written:", result.read_text().strip() if result.exists() else "NO")
print("repo changes:", subprocess.run(["git", "-C", str(repo), "status", "--short"],
                                      capture_output=True, text=True).stdout.strip() or "none")
