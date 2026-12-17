# t1 evidence — Persian RTL orange signup form

Artifact: `signup-fa.html` (workspace root, 8,102 bytes, 245 lines)
Verification harness: `scripts/verify-signup-fa.mjs` (headless Chromium via @sparticuz/chromium 131 + puppeteer-core 23)
Raw JSON: `artifacts/signup-fa-verification.json` — summary: total 30, passed 30, failed 0
Screenshots: `artifacts/screenshots/signup-fa-{375,1280,errors,success}.png`

## Static / computed

| Fact | Measured |
|---|---|
| HTTP status | 200 |
| Root direction | dir="rtl", computed direction rtl (html + body), lang="fa" |
| Submit button bg | rgb(194, 65, 12) = #c2410c → HSL h 17.5°, s 88.3%, l 40.4% |
| Orange surfaces (h 15–45, s>50) | 3 distinct: body rgb(255,247,237) h33.3 s100 · .brand-mark h17.5 s88.3 · .btn h17.5 s88.3 |
| Contrast | label 13.27:1 · body text 14.88:1 · button text 5.18:1 |
| Inputs / labels | 3 / 3 |
| Associations | full-name → «نام و نام خانوادگی» · contact → «ایمیل یا شماره موبایل» · password → «رمز عبور» (type=password) |
| Button on load | enabled, text + accessible name «ثبت‌نام» |
| Inline assets | styleTagCount 1, inlineScriptCount 1, externalAssetRefs [], resourceEntries [] |

## State matrix

| Interaction | Errors | Success | URL path | Requests |
|---|---|---|---|---|
| Load | 0 | hidden | unchanged | — |
| Empty submit | 3 (err-name, err-contact, err-password) | hidden | unchanged | 0 |
| Invalid contact `not-an-email` | 1 (err-contact) | hidden | unchanged | 0 |
| Valid email submit | 0 | visible «ثبت‌نام شما با موفقیت انجام شد …» | unchanged | 0 |
| Valid phone submit `09121234567` | 0 | visible | unchanged | 0 |

Whole-session network log: 1 request — the document itself. 0 external origins, 0 failed, 0 console errors.

## Geometry

| Width | scrollWidth | viewport | overflow | controls |
|---|---|---|---|---|
| 375 | 375 | 375 | none | x29 w317 h53.2 at y 257.4 / 356.4 / 455.4, button y524.5 — all inside, stacked, no overlap |
| 1280 | 1280 | 1280 | none | x455 w370 at y 303.9 / 402.9 / 501.9, button y571 — all inside, stacked, no overlap |

## Not verified

Visual inspection of the screenshots (`look_at_image` / `browser_eval` were not available in this session).
