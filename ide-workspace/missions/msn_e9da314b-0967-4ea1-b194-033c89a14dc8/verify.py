import re
import sys
import pathlib

html = pathlib.Path("index.html").read_text(encoding="utf-8")
readme = pathlib.Path("README.md").read_text(encoding="utf-8")
probe = pathlib.Path("responsive-probe.html").read_text(encoding="utf-8")

checks = {
    "form_element": "<form" in html,
    "email_field": 'type="email"' in html,
    "password_field": 'type="password"' in html,
    "submit_button": 'type="submit"' in html,
    "submit_label_persian": "ورود" in html,
    "rtl_fa": ('dir="rtl"' in html and 'lang="fa"' in html),
    "prevents_navigation": "preventDefault" in html,
    "readme_mentions_index": "index.html" in readme,
    "readme_server_cmd": "http.server" in readme,
}

pattern = re.compile(r"(api[_-]?key|client_secret|bearer\s+[A-Za-z0-9]|password\s*=\s*[^\s\"']+)", re.I)
hits = [m.group(0) for m in pattern.finditer(html + "\n" + readme + "\n" + probe)]
checks["no_hardcoded_secrets"] = len(hits) == 0

for name, ok in checks.items():
    print(("PASS" if ok else "FAIL") + " " + name)
print("secret_matches " + str(len(hits)))
print("index_html_bytes " + str(len(html)))
sys.exit(0 if all(checks.values()) else 1)
