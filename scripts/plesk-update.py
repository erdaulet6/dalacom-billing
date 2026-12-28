"""The update archive for Plesk: ALL server files (billing, tech module, launchers), so that no file can be left behind on the server,
plus the list of their sums (deploy/plesk/release.json) that /dalacom/v1/health compares with. No settings, no data, no tokens.
    python scripts/plesk-update.py <out.zip> [--dist]"""
import hashlib, json, os, re, subprocess, sys, zipfile
out, dist = sys.argv[1], "--dist" in sys.argv
os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
names = subprocess.check_output(["git", "ls-files", "-co", "--exclude-standard", "-z", "src", "oss/src", "oss/db", "migrations", "deploy/plesk"]).decode("utf8").split("\0")
files = sorted(n for n in names if n and os.path.isfile(n) and re.search(r"\.(ts|mjs|js|json|sql)$", n) and n != "deploy/plesk/release.json")
bad = [n for n in files if re.search(r"(^|/)\.env|\.env$|/data/|password|\.db", n)]
assert not bad, bad
if os.path.exists("deploy/plesk/release.json"): sys.exit("deploy/plesk/release.json лежит в проекте: удалите, он только для архива")
data = {n: open(n, "rb").read() for n in files}
release = re.search(r'RELEASE = "(\d+)"', data["src/release.ts"].decode()).group(1)
data["deploy/plesk/release.json"] = json.dumps({"release": release, "files": {n: hashlib.sha256(b).hexdigest() for n, b in data.items()}}, indent=1).encode()
if dist:
    for d, _, fs in os.walk("dist"):
        for f in fs: p = os.path.join(d, f).replace("\\", "/"); data[p] = open(p, "rb").read()
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for n, b in data.items():
        i = zipfile.ZipInfo(n, (2026, 12, 28, 12, 0, 0)); i.external_attr = 0o100644 << 16; i.compress_type = 8; i.create_system = 3; z.writestr(i, b)
with zipfile.ZipFile(out) as z:
    assert z.testzip() is None
    print(f"release {release}: {len(z.namelist())} files, {os.path.getsize(out) // 1024} KB, modes", {oct(i.external_attr >> 16) for i in z.infolist()})
