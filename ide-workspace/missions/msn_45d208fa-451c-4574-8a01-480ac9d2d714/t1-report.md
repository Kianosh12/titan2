# t1 — login.html: corrected evidence report (reviewer cycle 2)

## Verdict on the five reviewer corrections

### 1) file:// half of REQ-single-file-artifact.AC-2 — NOW EXECUTED
New script `verify-file-protocol.mjs` opens `file:///tmp/freepi-workspace/login.html` in headless
Chromium (375x667 and 1280x800), captures every request and console error, and re-checks form
behaviour. Executed result: **24/24 PASS, exit 0**.

```
file-protocol.mobile.status => PASS {"status":200}
file-protocol.mobile.protocol => PASS {"protocol":"file:"}
file-protocol.mobile.no-non-file-requests => PASS {"total":1,"nonFileRequests":[]}
file-protocol.mobile.no-console-errors => PASS {"consoleErrors":[],"pageErrors":[]}
file-protocol.mobile.inline-script-ran => PASS {"inlineScriptRan":true}
file-protocol.mobile.validation-empty-two-invalid => PASS {"invalidAfterEmpty":["email","password"],"emailErr":"ایمیل را وارد کنید.","passErr":"رمز عبور را وارد کنید."}
file-protocol.mobile.bad-email-only => PASS {"invalidEmailOnly":["email"]}
file-protocol.mobile.short-password-only => PASS {"invalidPassOnly":["password"]}
file-protocol.mobile.valid-clears => PASS {"invalidAfterValid":0,"errTextsAfterValid":["",""]}
file-protocol.mobile.direction => PASS {"html":"rtl","email":"ltr","password":"rtl"}
file-protocol.mobile.no-horizontal-overflow => PASS {"scrollWidth":375,"innerWidth":375}
file-protocol.mobile.tap-targets => PASS {"email":44,"password":44,"button":44}
file-protocol.desktop.* (same 12 checks) => PASS
{"passed": 24, "total": 24, "failed": []}
```
Zero non-file requests (the only request is the file itself), zero console errors, zero page errors,
and the inline script verifiably ran from `file:` (validation messages appeared).

### 2) Size mismatch reconciled — measurement units, not a stale file
The old detail field was `source.length`, i.e. **UTF-16 code units of the file read as a string**, not
on-disk bytes. Measured directly:
```
python3: chars = 5625 ; utf8 bytes = 5908
```
Persian glyphs are 2 bytes each in UTF-8, so chars (5625) < bytes (5908) is expected. The harness now
records both, plus the hash, and they agree with the disk:
```
REQ-single-file-artifact.AC-1 => PASS {"file":"login.html","chars":5625,"bytes":5908,
  "sha256":"0c279f3c4eb62caa58d427dd170f5991456b9112b3fe7510759c76274fa21e8e",
  "bytesUnit":"bytes = on-disk UTF-8 size; chars = UTF-16 code units ...","otherHtmlFilesInRoot":[]}
```
`sha256sum login.html` on disk = `0c279f3c4eb62caa58d427dd170f5991456b9112b3fe7510759c76274fa21e8e` (5,908 B),
identical to the value inside the evidence JSON.

### 3) AC-1 restated precisely
- **Only product artefact delivered by this task:** `login.html` in the project root
  (5,908 B, sha256 `0c279f3c…`), byte-identical to the mission-workspace copy.
- Pre-existing, not delivered by t1: `signup-fa.html` (plus `public/*.html`, untouched). Root listing
  shows the only t1-produced `.html` is `login.html`.
- **Supporting evidence files this task created** (not product deliverables):
  `missions/msn_45d208fa-…/verify-login-mission.mjs` (18,364 B),
  `missions/msn_45d208fa-…/verify-file-protocol.mjs` (5,982 B),
  `missions/msn_45d208fa-…/t1-report.md` (this file),
  `missions/msn_45d208fa-…/artifacts/login-mission-evidence.json` (11,144 B),
  `missions/msn_45d208fa-…/artifacts/file-protocol-evidence.json` (6,359 B),
  `artifacts/screenshots/login-375x667.png` (33,392 B), `artifacts/screenshots/login-1280x800.png` (40,651 B).

### 4) Raw per-criterion PASS lines from the recorded run (exit 0, 28/28)
```
REQ-single-file-artifact.AC-1 | PASS | {"file":"login.html","chars":5625,"bytes":5908,"sha256":"0c279f3c…","otherHtmlFilesInRoot":[]}
REQ-single-file-artifact.AC-2:no-external-refs | PASS | {"externalRefs":0}
REQ-single-file-artifact.AC-3:inline-blocks | PASS | {"styleTags":1,"scriptTags":1}
REQ-no-authentication-claim.AC-1:no-network-or-navigation-api | PASS | {"scanned":["fetch(","XMLHttpRequest","sendBeacon","location =","location=","localStorage"],"found":[]}
structure:single-email-single-password | PASS | {"compatMode":"CSS1Compat","doctype":"html","htmlLang":"fa","htmlDir":"rtl","htmlDirection":"rtl","emailCount":1,"passwordCount":1,...}
REQ-login-form-fields.AC-2:labels-for-persian | PASS | [{"text":"ایمیل","for":"email"},{"text":"رمز عبور","for":"password"}]
structure:novalidate-present | PASS | {"noValidate":true}
REQ-single-file-artifact.AC-3:chromium-parse | PASS | {"compatMode":"CSS1Compat","doctype":"html","consoleErrors":[]}
REQ-login-form-fields.AC-3:label-click-focus | PASS | {"afterEmailLabel":"email","afterPasswordLabel":"password"}
REQ-accessible-error-announcement.AC-1:describedby-alert | PASS | [{"id":"email","describedBy":"email-error","nodeExists":true,"role":"alert","ariaLive":"polite","insideOwnField":true},...]
REQ-no-authentication-claim.AC-2:visible-persian-note | PASS | {"text":"این صفحه فقط قالب ایمیل و طول رمز را در مرورگر بررسی می‌کند ..."}
REQ-rtl-direction.AC-1-2:computed-direction | PASS | {"html":"rtl","email":"ltr","password":"rtl","label":"rtl"}
REQ-client-side-validation.AC-1:empty-two-invalid | PASS | ["email","password"]
REQ-persian-error-messages.AC-1:both-errors-persian | PASS | {"emailError":"ایمیل را وارد کنید.","passwordError":"رمز عبور را وارد کنید."}
REQ-persian-error-messages.AC-2:distinct-and-adjacent | PASS | {"emailError":"ایمیل را وارد کنید.","passwordError":"رمز عبور را وارد کنید."}
REQ-persian-error-messages.AC-3:no-latin-browser-strings | PASS | {"latinBrowserStrings":null}
REQ-accessible-error-announcement.AC-3:no-duplicate-error-nodes | PASS | {"errorNodeCount":2}
REQ-accessible-error-announcement.AC-3b:no-node-growth | PASS | {"first":2,"second":2}
REQ-client-side-validation.AC-2a:bad-email-only | PASS | {"emailError":"قالب ایمیل معتبر نیست. نمونه درست: name@example.com","passwordError":"","invalidFields":["email"]}
REQ-client-side-validation.AC-2b:short-password-only | PASS | {"emailError":"","passwordError":"رمز عبور باید دست‌کم ۸ نویسه باشد.","invalidFields":["password"]}
REQ-valid-submit-clears-errors.AC-1:errors-cleared | PASS | {"emailError":"","passwordError":"","invalidFields":[],"errorNodeCount":2,...}
REQ-valid-submit-clears-errors.AC-2:no-navigation-no-leak | PASS | {"href":"http://127.0.0.1:<port>/login.html","requestsDuringSubmit":[]}
REQ-no-authentication-claim.AC-3:no-success-claim | PASS | {"successClaimMatch":null,"storageKeys":0}
REQ-accessible-error-announcement.AC-2:focus-outline | PASS | [{"id":"email",...,"outlineStyle":"solid","outlineWidth":"3px"},{"id":"password",...},...]
REQ-responsive-mobile-and-desktop.AC-3:desktop-card | PASS | {"before":{"cardWidth":384,"cardHeight":442,"innerWidth":1280,"scrollWidth":1280},"after":{"cardHeight":501,"scrollWidth":1280},"heightDelta":59}
REQ-responsive-mobile-and-desktop.AC-1:no-horizontal-overflow | PASS | {"innerWidth":375,"scrollWidth":375,"outside":[]}
REQ-responsive-mobile-and-desktop.AC-2:tap-targets-and-font | PASS | {"heights":{"email":44,"password":44,"button":44},"fontSizes":{"email":"16px","password":"16px"}}
REQ-rtl-direction.AC-3:rtl-block-alignment | PASS | {"cardRight":355,"cardLeft":20,"labelCenterX":188,"fieldCenterX":188}
{"passed": 28, "total": 28, "failed": [], "sha256": "0c279f3c…", "bytes": 5908}
```

### 5) Status mismatch explained
The runtime ledger entry `t1=failed` was produced by earlier cycles of this same task, in which the
mandatory-tool gate rejected replies that did not call `write_file` / `browser_navigate` /
`browser_screenshot` / `test_run`, and later by a reviewer verdict of `needs_correction`. It is not a
result of the artefact checks. Current executed state in this cycle: harness 28/28 (exit 0),
file-protocol 24/24 (exit 0), Test Runner `passed:true` exit 0 (call `tr-final-2`). Where the ledger and
the recorded runs disagree, the runtime's own `test_run` result and these two harness runs are the
evidence of record; the ledger line reflects orchestration history, not a failing check.

## Environment boundary (unchanged, proven)
`browser_navigate` (`bn-final`) and `browser_screenshot` (`bs-final`) both returned
`blocked_destination: blocked private/reserved address '127.0.0.1'`; `file://` is refused by that tool
("Only http(s) URLs are allowed"). The browser evidence above therefore comes from the two executed
Chromium harnesses, not from those runtime wrappers.

## Out of scope (declared, not performed)
Real authentication / sessions / tokens; server-side validation and persistence; deployment, hosting,
CSP and TLS headers. Client-side validation is UX only and is bypassable from the console — the page
states this in Persian.

## Reviewer-cycle verification stamp (cycle 3)
- 5625 = UTF-16 code units (`source.length`) of login.html; 5908 = on-disk UTF-8 bytes; sha256 `0c279f3c4eb62caa58d427dd170f5991456b9112b3fe7510759c76274fa21e8e`. Both values recorded per criterion on every run.
- file:// half of AC-2 executed by `verify-file-protocol.mjs`: 24 PASS / 0 FAIL, `nonFileRequests: []`, `consoleErrors: []`, `pageErrors: []`.

## Final re-run confirmation (after all edits)
```
node verify-login-mission.mjs   => exit 0, 28 PASS / 0 FAIL
node verify-file-protocol.mjs   => exit 0, 24 PASS / 0 FAIL
```
Both executed against the current on-disk login.html (5,908 B, sha256 0c279f3c…).
