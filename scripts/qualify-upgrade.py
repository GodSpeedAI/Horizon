"""A real upgrade between two published headless releases, on data with an organization in it.

  python3 -I scripts/qualify-upgrade.py <old horizon-server> <new horizon-server> <new work folder>

The new release starts clean; then the old one stores an organization, and the new one, on the same data, has to show it,
store another, and still have both after a restart. Both run with a home of their own inside the work folder.
"""
import json, os, subprocess, sys, threading, urllib.request, urllib.error
old, new, work = map(os.path.abspath, sys.argv[1:4])  # the servers run in the work folder
os.makedirs(work + "/home")  # refuses a folder that is there already
def run(server, data, steps):
    env = {k: v for k, v in os.environ.items() if not k.startswith("HORIZON") and not k.startswith("XDG_")}; env["HOME"] = work + "/home"
    p = subprocess.Popen([server, "serve", "--desktop", "--data", data], env=env, cwd=work, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=open(work + "/err.log", "a"), text=True)
    late = threading.Timer(60, p.kill); late.start()  # ends the wait below: the pipe closes with it
    try:
        for line in p.stdout:
            if line.startswith("horizon-desktop-ready"): r = json.loads(line.split(" ", 1)[1]); late.cancel(); break
        else: raise SystemExit("never ready: " + open(work + "/err.log").read()[-600:])
        cookie = [""]
        def ask(path, body=None):
            q = urllib.request.Request(r["url"].rstrip("/") + path, None if body is None else json.dumps(body).encode(), {"content-type": "application/json", "origin": r["url"].rstrip("/"), "sec-fetch-site": "same-origin", "cookie": cookie[0]})
            try:
                a = urllib.request.urlopen(q, timeout=60); c = a.headers.get("set-cookie")
                if c: cookie[0] = c.split(";")[0]
                return a.status, a.read().decode()
            except urllib.error.HTTPError as e: return e.code, e.read().decode()[:400]
        before = ask("/desk/organization")[0]; pair = ask("/desk/pair", {"code": r["code"]}); return before, pair[0], steps(ask)
    finally:
        late.cancel(); p.stdin.close()
        try: code = p.wait(20)
        except subprocess.TimeoutExpired: p.kill(); p.wait(); code = "none in 20 s after its stdin closed"
        if code != 0: print(f"FAIL  {server} did not stop cleanly: exit {code}"); sys.exit(1)
def make(t): return {"op": "create", "title": t, "namespace": t.lower().replace(" ", "-"), "origin": "existing", "synthetic": False, "documents": [{"id": "HOW", "title": "how.md", "text": "The Clerk records each order. The Manager approves orders above 100."}]}
def titles(ask): s, b = ask("/desk/organization"); return s, [t for t in ("Shop One", "Shop Two") if t in b], b[:200] if s != 200 else ""
def must(name, got, want):
    print(("ok    " if got == want else "FAIL  ") + name, "" if got == want else json.dumps(got)[:600])
    if got != want: sys.exit(1)
def add(ask, t):
    s, b = ask("/desk/organization", make(t)); return s == 200 and json.loads(b).get("ok") is True
data, one, both = work + "/data", (200, ["Shop One"], ""), (200, ["Shop One", "Shop Two"], "")
# Nobody gets in before pairing (401), and the code pairs (200).
must("the new release, clean", run(new, work + "/fresh", lambda a: (add(a, "Shop One"), titles(a))), (401, 200, (True, one)))
must("the old release stores an organization", run(old, data, lambda a: (add(a, "Shop One"), titles(a))), (401, 200, (True, one)))
must("the new release shows it and stores another", run(new, data, lambda a: (titles(a), add(a, "Shop Two"), titles(a))), (401, 200, (one, True, both)))
must("both are there after a restart", run(new, data, titles), (401, 200, both))
