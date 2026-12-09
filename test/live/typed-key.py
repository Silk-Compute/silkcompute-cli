"""The typed-key path on Windows, driven the way a person would drive it.

`silkcompute add` asks for a key only in a terminal, so it runs here in a
Windows console (ConPTY, through pywinpty): the key is typed into the
password prompt, the CLI is told yes to saving it, and then the key must be
in HKCU\\Environment, `list` must find it there with SILK_API_KEY unset, and
`remove` must take it out again. The key comes in TYPED_KEY and is never
printed.

    python test/live/typed-key.py dist/cli.js
"""

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import winreg

from winpty import PtyProcess

# The console's box drawing, on a runner whose output is cp1252.
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
key = os.environ.pop("TYPED_KEY", "").strip()
if not key:
    sys.exit("TYPED_KEY is not set")
os.environ.pop("SILK_API_KEY", None)
cli = os.path.abspath(sys.argv[1])
node = shutil.which("node")
state = os.path.join(os.environ["APPDATA"], "silkcompute", "state.json")
failures = []


def mask(text):
    return re.sub(r"sk-[A-Za-z0-9_-]{8,}", "sk-<masked>", text.replace(key, "<key>"))


def plain(text):
    return re.sub(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[=>]", "", text)


def check(name, ok, detail=""):
    print(("ok     " if ok else "FAIL   ") + name + (": " + detail if detail else ""), flush=True)
    if not ok:
        failures.append(name)


def user_key():
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as handle:
            return winreg.QueryValueEx(handle, "SILK_API_KEY")[0]
    except FileNotFoundError:
        return None


class Console:
    def __init__(self, args):
        self.proc = PtyProcess.spawn(args, env=dict(os.environ), dimensions=(40, 200))
        self.text = ""
        threading.Thread(target=self.pump, daemon=True).start()

    def pump(self):
        while True:
            try:
                chunk = self.proc.read(4096)
            except Exception:
                return
            if not chunk:
                if not self.proc.isalive():
                    return
                time.sleep(0.05)
            self.text += chunk

    def screen(self):
        return mask(plain(self.text))

    def wait(self, patterns, timeout=120):
        end = time.time() + timeout
        while time.time() < end:
            for pattern in patterns:
                if re.search(pattern, plain(self.text)[self.seen:]):
                    self.seen = len(plain(self.text))
                    return pattern
            if not self.proc.isalive():
                time.sleep(1)
                return None
            time.sleep(0.2)
        return None

    seen = 0


def silk(*args):
    done = subprocess.run([node, cli, *args], capture_output=True, text=True, encoding="utf-8", timeout=120)
    text = mask(plain(done.stdout + done.stderr))
    print(f"$ silkcompute {' '.join(args)} (exit {done.returncode})\n" + "\n".join("  " + line for line in text.splitlines()))
    return done.returncode, text


check("no key in the user environment before", user_key() is None)

console = Console([node, cli, "add", "codex"])
answers = 0
save = r"Save your API key in Windows settings for future terminals\?"
if console.wait([r"API key"]):
    time.sleep(0.5)
    for char in key:
        console.proc.write(char)
    time.sleep(0.3)
    console.proc.write("\r")
    answers += 1
    found = console.wait([r"standard \(filtered\) models\?", save])
    if found and found.startswith("standard"):
        time.sleep(0.3)
        console.proc.write("\r")  # the default: no
        found = console.wait([save])
    if found == save:
        time.sleep(0.3)
        console.proc.write("\r")  # the default: yes
        answers += 1
end = time.time() + 60
while console.proc.isalive() and time.time() < end:
    time.sleep(0.2)
print("--- the console\n" + console.screen() + "\n---", flush=True)
check("add asked for the key and whether to save it", answers >= 2, f"{answers} prompts answered")
check("add said it saved the key", "Saved your API key in Windows settings" in plain(console.text))
saved = user_key()
check("the key is in HKCU\\Environment", saved == key, "absent" if saved is None else "present" if saved == key else "a different value")
try:
    remembered = json.load(open(state, encoding="utf-8")).get("windowsKey")
except FileNotFoundError:
    remembered = None
check("the state remembers the key is ours", remembered is True)

code, text = silk("list")
check("list finds the key in Windows settings", "Windows settings (working)" in text)
code, text = silk("update")
check("update runs on the saved key", code == 0)
code, text = silk("remove", "-y")
check("remove says the key went", "Removed your API key from Windows settings" in text)
check("the key is gone from HKCU\\Environment", user_key() is None)
check("the state file is gone", not os.path.exists(state))

sys.exit(1 if failures else 0)
