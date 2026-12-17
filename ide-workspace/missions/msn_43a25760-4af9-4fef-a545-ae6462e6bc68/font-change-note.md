# Font change note — task t1 (webfont commit)

## Chosen family
- **Family:** `Vazirmatn` — declared once in `public/styles/tokens.css` (`font-family: "Vazirmatn"`), matching the first entry of `--font-family-base` character-for-character.
- **Source:** npm registry tarball `vazirmatn@33.0.3`, files `package/fonts/webfonts/Vazirmatn-Regular.woff2` and `package/fonts/webfonts/Vazirmatn-Bold.woff2` (fetched with curl; http=200, 12,963,103 bytes).
- **Licence identifier:** SIL Open Font License, Version 1.1 — committed as `public/fonts/Vazirmatn-OFL.txt` (4,391 B, "Copyright 2015 The Vazirmatn Project Authors").
- **Weights:** 400 (Regular, 50,684 B) and 700 (Bold, 51,020 B), both `format("woff2")`, `font-display: swap`, relative `../fonts/...` URLs.
- **Fallback tail preserved:** `"Vazirmatn", "Persian UI", "Noto Naskh Arabic", "Segoe UI", system-ui, sans-serif` (5 entries after the first, ends in the generic `sans-serif`).

## Why the old blocks were repointed, not a third block added
`public/styles/tokens.css` previously declared two `truetype` rules for `"Persian UI"` pointing at `persian-ui-{regular,bold}.ttf`. Those two blocks were repointed at the woff2 assets and renamed to `Vazirmatn`, keeping the sheet at exactly two `@font-face` blocks so no second declaration site was invented. The legacy TTFs (~1.4 MB total) are now unreferenced by CSS but were left in place — deleting them was not requested.

## One comment-only edit on an in-scope page
`public/login-glass.html` line 26, comment text only: "no @font-face download" -> "no webfont download". That prose was the only reason a literal `@font-face` grep matched a second file under `public/`; no CSS rule, markup or behaviour changed.

## Grep evidence (executed, exit_code 0)
```
FILES_WITH_FONTFACE=["public/styles/tokens.css"]
BLOCK_COUNT=2
HAS_400=true HAS_700=true
SRCS=[{"u":"../fonts/Vazirmatn-Regular.woff2","exists":true,"bytes":50684},
      {"u":"../fonts/Vazirmatn-Bold.woff2","exists":true,"bytes":51020}]
FONTFACE_FAMILY=Vazirmatn TOKEN_FIRST=Vazirmatn MATCH=true
STACK=["Vazirmatn","Persian UI","Noto Naskh Arabic","Segoe UI",system-ui,sans-serif] FALLBACKS_AFTER_FIRST=5 LAST=sans-serif
EXTERNAL_REF=false
CSP_HITS=0
PKG_SHA=b2f78dddab2adfaf270d5d181a246615a3d3ad401819d942c1e1956d2f1116b6
SERVER_MJS_GIT=""
OFL_LICENSE=true OFL_FAMILY=true
WOFF2_MAGIC=wOF2,wOF2
```
`EXTERNAL_REF=false` covers `url(...)` / `href` references beginning `http://`, `https://` or `//` across every `.css`, `.html` and `.js` file under `public/`. `PKG_SHA` equals the pre-change baseline, so no dependency, script or build step was added. `SERVER_MJS_GIT=""` means `src/api/server.mjs` is unmodified — its existing `.woff2` -> `font/woff2` mapping at line 35 already covers the new asset.

## t2 — pages made to consume the canonical declaration
- `public/login.html` and `public/login-glass.html` had mirrored `--font-family-base` values but no font source at all, so `"Vazirmatn"` resolved to nothing. Both now carry `<link rel="stylesheet" href="styles/tokens.css" />` before their inline `<style>`, so the single `@font-face` site in tokens.css backs them (no second declaration site added).
- `public/dashboard.html` hardcoded `font-family:"Vazirmatn","IRANSans",system-ui,"Segoe UI",Tahoma,sans-serif`; it now links tokens.css and uses `font-family:var(--font-family-base)`, which removes the unbacked `"IRANSans"` entry.
- `public/index.html` already linked `./styles/tokens.css` + `./styles/app.css`; `app.css` line 10 applies `var(--font-family-base)`. Unchanged.
- tokens.css still contains exactly three selectors (`@font-face` x2, `:root`), so linking it introduces no element-level rules; each page's inline `:root` follows the link and still wins for shared tokens.
- Side effect to review: login.html / login-glass.html now make one extra stylesheet + two woff2 requests, so their "single document request" / "no network request" framing no longer holds.

## Not verified in this task (handed to t3)
Runtime delivery and rendering: font URL HTTP status and content-type, `document.fonts.check` for Persian text, and 375 px / 1280 px screenshots. No browser evidence was produced here, and none is claimed.
