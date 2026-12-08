"""Spike: read Codex usage through its app server. Sends no prompt, so it uses no quota.

Run: python3 -I spikes/codex_rate_limits.py
"""
import json
import select
import subprocess
import sys
import time

proc = subprocess.Popen(
    ["codex", "app-server"],
    stdin=subprocess.PIPE,
    stdout=subprocess.PIPE,
    stderr=subprocess.DEVNULL,
    text=True,
    bufsize=1,
)


def send(message):
    proc.stdin.write(json.dumps(message) + "\n")
    proc.stdin.flush()


def reply(request_id, timeout=20):
    end = time.time() + timeout
    while time.time() < end:
        if not select.select([proc.stdout], [], [], 1)[0]:
            continue
        line = proc.stdout.readline()
        if not line:
            break
        message = json.loads(line)
        if message.get("id") == request_id:
            return message
    sys.exit(f"no reply to request {request_id}")


try:
    send({"id": 1, "method": "initialize",
          "params": {"clientInfo": {"name": "spike", "version": "0.0.1"}}})
    reply(1)
    send({"method": "initialized"})
    send({"id": 2, "method": "account/rateLimits/read"})
    answer = reply(2)
    print(json.dumps(answer.get("result") or answer.get("error"), indent=2))
finally:
    proc.kill()
