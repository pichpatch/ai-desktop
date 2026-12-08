"""Step 0 spike: start a session, resume it with only a new message. THIS USES SUBSCRIPTION QUOTA.

Run: python3 -I spikes/run_resume_spikes.py <claude|codex|opencode|agy> <empty work folder>

Two runs per CLI, with all permissions skipped, in a throwaway git folder. API-key
variables are never passed to the child.

The throwaway folder is NOT a sandbox: with permissions skipped, a CLI can do anything
your user account can. Run this only when you accept that.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

CLI, WORK = sys.argv[1], Path(sys.argv[2]).resolve()
HOME = os.environ["HOME"]
ENV = {k: os.environ[k] for k in ("HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG") if k in os.environ}
ENV["PATH"] = f"/opt/homebrew/bin:{HOME}/.local/bin:{HOME}/.opencode/bin:/usr/bin:/bin:/usr/sbin:/sbin"
ENV["TERM"] = "dumb"

repo, out = WORK / CLI / "repo", WORK / CLI / "out"
repo.mkdir(parents=True, exist_ok=True)
out.mkdir(parents=True, exist_ok=True)
if not (repo / ".git").exists():
    (repo / "README.md").write_text("Throwaway folder for a CLI test.\n")
    for args in (["init", "-q"], ["add", "."],
                 ["-c", "user.name=spike", "-c", "user.email=spike@localhost", "commit", "-qm", "init"]):
        subprocess.run(["git", "-C", str(repo), *args], check=True)

history = "".join(
    f"[{CLI}-resume message {i}] pm: item {i} covers screen {i % 7}, rule {i * 13 % 101} and open point "
    f"{i * 29 % 97}. user: noted, keep rule {i * 13 % 101} and revisit point {i * 29 % 97} after module {i * 7 % 53}.\n"
    for i in range(40))
FIRST = ("You are `dev` in a test harness. Do only what the last message asks.\n" + history
         + "new request: reply with the single word READY. Use no tools.\n")
SECOND = "new request: reply with the single word OK. Use no tools.\n"


def run(name, argv, stdin=""):
    done = subprocess.run(argv, input=stdin, capture_output=True, text=True, env=ENV, cwd=repo, timeout=420)
    (out / f"{name}.stdout").write_text(done.stdout)
    (out / f"{name}.stderr").write_text(done.stderr)
    print(f"{name}: exit={done.returncode}")
    if done.returncode != 0 or not done.stdout.strip():
        print(done.stderr[-1500:] or done.stdout[-1500:])
        sys.exit(f"{name} failed; stopping {CLI}")
    return [json.loads(line) for line in done.stdout.splitlines() if line.startswith("{")]


def call(name, prompt, session=None):
    """Return (session id, usage per model call)."""
    if CLI == "claude":
        argv = ["claude", "-p", "--output-format", "stream-json", "--verbose", "--model", "haiku",
                "--dangerously-skip-permissions"] + (["--resume", session] if session else [])
        events = run(name, argv, prompt)
        usage = [e["message"]["usage"] for e in events if e["type"] == "assistant"]
        used = [{"read": u["cache_read_input_tokens"], "write": u["cache_creation_input_tokens"],
                 "uncached": u["input_tokens"]} for u in usage]
        return next(e["session_id"] for e in events if e["type"] == "result"), used
    if CLI == "codex":
        argv = ["codex", "exec"] + (["resume"] if session else []) + [
            "--json", "-m", "gpt-6-luna", "-c", 'model_reasoning_effort="low"',
            "--dangerously-bypass-approvals-and-sandbox"] + ([session] if session else []) + ["-"]
        events = run(name, argv, prompt)
        sid = session or next(e["thread_id"] for e in events if e["type"] == "thread.started")
        return sid, [e["usage"] for e in events if e["type"] == "turn.completed"]
    if CLI == "opencode":
        argv = ["opencode", "run", "--format", "json", "--dir", str(repo), "-m",
                "opencode-go/deepseek-v4.1-flash", "--auto"] + (["--session", session] if session else []) + [prompt]
        events = run(name, argv)
        used = [e["part"]["tokens"] for e in events if e["type"] == "step_finish"]
        return events[0]["sessionID"], used
    if CLI == "agy":
        argv = ["agy", "--output-format", "stream-json", "--model", "gemini-4-hydrogen-low",
                "--dangerously-skip-permissions"] + (["--conversation", session] if session else []) + ["-p", prompt]
        events = run(name, argv)
        result = next(e["result"] for e in events if e["event"] == "result")
        used = [e["step_update"]["usage"] for e in events
                if e["event"] == "step_update" and "usage" in e["step_update"]]
        return result["conversation_id"], used
    sys.exit("unknown CLI")


sid, used = call("start", FIRST)
print("  start :", json.dumps(used))
sid2, used = call("resume", SECOND, sid)
print("  resume:", json.dumps(used))
print("  same session id after resume:", sid == sid2)
