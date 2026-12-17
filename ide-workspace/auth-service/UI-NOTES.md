# t2 — UI surfaces: notes, measured values, residual caveats

Screens: `/login`, `/register` (served by the t1 server). One token stylesheet,
`public/tokens.css`, is linked by both pages before `public/base.css`; no other
delivered stylesheet declares a colour.

## Palette roles (the orange-vs-AA conflict, resolved)

| Role | Token | Value | Measured |
| --- | --- | --- | --- |
| page surface | `--color-surface-page` | `#F5F5F2` | neutral (hue 60°, sat 13%) — not orange |
| card surface | `--color-surface-card` | `#FFFFFF` | — |
| body text | `--color-text` | `#1B1B18` | 17.26:1 on card |
| muted text | `--color-text-muted` | `#57574F` | 7.29:1 on card |
| primary fill (orange) | `--color-accent` | `#C2410C` | hue 17°, sat 88%, red channel highest |
| button label | `--color-accent-contrast` | `#FFFFFF` | 5.18:1 on the fill |
| focus ring / accent text | `--color-focus` | `#9A3412` | 7.31:1 on card, 7.31:1 ring-vs-input |
| input border | `--color-border` | `#57574F` | 7.29:1 (past the 3:1 non-text rule) |
| error text | `--color-danger` | `#9B1C13` | 8.17:1 on card, 7.15:1 on its own tint |

Orange is therefore an **accent role only** (primary button, focus ring, card
top rule, link colour at `--color-accent-strong`). No orange text sits on a
light surface at body size, which is what lets the theme and AA coexist.

## Measured in a real browser (headless Chromium, DOM computed styles)

`node scripts/ui-audit.mjs` → `evidence/ui-audit.json`, screenshots in
`evidence/screenshots/` (login + register at 360 and 1280, plus two error states).

| Page | Width | dir | Heading | scrollWidth ≤ innerWidth | min text contrast | border | focus ring | labels | autocomplete |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| /login | 360 | rtl | ورود به حساب | 360 ≤ 360 | 5.18:1 | 7.29:1 | 7.31:1 | all resolve | `email`, `current-password` |
| /register | 360 | rtl | ساخت حساب جدید | 360 ≤ 360 | 5.18:1 | 7.29:1 | 7.31:1 | all resolve | `email`, `new-password`, `new-password` |
| /login | 1280 | rtl | ورود به حساب | 1280 ≤ 1280 | 5.18:1 | 7.29:1 | 7.31:1 | all resolve | `email`, `current-password` |
| /register | 1280 | rtl | ساخت حساب جدید | 1280 ≤ 1280 | 5.18:1 | 7.29:1 | 7.31:1 | all resolve | `email`, `new-password`, `new-password` |

Every input rect sits inside the viewport at both widths (asserted per input in
the JSON, not just the page-level `scrollWidth`).

## States wired to the real contract (nothing optimistic)

| Server response | UI behaviour |
| --- | --- |
| `400 validation_error` | per-field text from `body.fields`, `aria-invalid="true"` on the offending inputs, focus moved to the first invalid field |
| `401 invalid_credentials` | one non-enumerating form message, exactly the server's `message` |
| `409 account_exists` | form message "این ایمیل قبلاً ثبت شده است…" |
| `429 rate_limited` | form message quoting the server's `retry_after` seconds |
| `5xx` / network failure | explicit failure text; the button returns to its normal label — no success is ever shown |
| `200`/`201` | navigation to `/account` only after the server actually answered |

While a request is in flight the submit button carries `aria-busy="true"`,
`disabled`, and the label «در حال ارسال…», then restores.

Rendered evidence for two states: `evidence/screenshots/login-error-360.png`
(client-side empty submit → 2 visible field errors, both inputs `aria-invalid`,
focus on `#login-email`) and `login-server-rejection-360.png` (real 401 →
form error `ایمیل یا رمز عبور نادرست است.`).

## Accessibility specifics

* Every control has a `label[for]`; hints and errors are joined into the input's
  `aria-describedby`, and error nodes are `role="alert"` + `aria-live="assertive"`.
* Errors are never colour-only: they carry a `⚠` glyph plus text, and the invalid
  input also gains a thicker inline-start border.
* `:focus-visible` gives a 3px `#9A3412` ring with `outline-offset` and a 6px
  `--color-focus-halo` halo, so focus is visible on both white and tinted fields.
* Logical properties only (`padding-inline`, `margin-block`, `border-inline-start`);
  a `grep` over both delivered stylesheets for `margin-left/right`,
  `padding-left/right`, `left:` and `right:` returns **0 hits**, so the layout is
  direction-agnostic by construction.
* `prefers-reduced-motion` disables the two transitions.

## Residual caveats (stated, not hidden)

1. The minimum measured text contrast is 5.18:1 — that is the white button label
   on the orange fill, comfortably above 4.5:1 but the thinnest margin on the
   page; lightening the orange would break it.
2. Persian copy uses whatever system font the platform provides (`system-ui`,
   then `Tahoma`); no webfont is shipped, so glyph shapes differ per OS. Metrics
   were measured on the host's DejaVu/Noto fallback.
3. `:focus-visible` behaviour was measured programmatically (`outline` and
   `box-shadow` differ from the unfocused state); it was not verified with a
   physical keyboard on the target OS.
4. The error tint `#FDECEA` is a warm near-white in the red family; it is
   distinguishable from the orange accent by hue and by the `⚠` glyph, but it is
   the one place where orange and the error family sit on the same screen.
5. Visual composition was checked by DOM geometry and computed styles, not by a
   human/screenshot review — the vision check on the captures was unavailable in
   this run (`HTTP 403`), so no aesthetic claim is made beyond the measurements.

## How to reproduce the measurements

```
cd auth-service
npm start &                                     # serves http://127.0.0.1:8000
BASE_URL=http://127.0.0.1:8000 node scripts/ui-audit.mjs        # full audit -> evidence/ui-audit.json + 6 PNGs
BASE_URL=http://127.0.0.1:8000 node scripts/live-probe.mjs      # compact per-cell probe
BASE_URL=http://127.0.0.1:8000 node scripts/console-check.mjs   # console/network/enhancement gate
npm test                                                        # 35 tests
```

## Second, independent live run

`node scripts/live-probe.mjs` (headless Chromium, `evidence/live-probe.txt`) re-checked
the same four page×width cells against the running server and printed HTTP status,
console errors, `document.dir`, heading, `scrollWidth`/`innerWidth`, submit-button
presence, and per-input `autocomplete`, `label[for]` resolution and rect containment:
every cell returned `status 200`, `consoleErrors []`, `dir rtl`, `scrollWidth == innerWidth`
(360 and 1280) and `rectInsideViewport true` for all inputs.

## Third live run — final readings (headless Chromium, fresh server)

All four page×width cells re-measured against `http://127.0.0.1:8000` after a clean restart:

| Cell | dir | scrollWidth / innerWidth | inputs inside | submit bg | hue / sat | page bg |
| --- | --- | --- | --- | --- | --- | --- |
| login @360 | rtl | 360 / 360 | true | `rgb(194,65,12)` | 17° / 94% (HSV) | `rgb(245,245,242)` |
| register @360 | rtl | 360 / 360 | true | `rgb(194,65,12)` | 17° / 94% | `rgb(245,245,242)` |
| login @1280 | rtl | 1280 / 1280 | true | `rgb(194,65,12)` | 17° / 94% | `rgb(245,245,242)` |
| register @1280 | rtl | 1280 / 1280 | true | `rgb(194,65,12)` | 17° / 94% | `rgb(245,245,242)` |

Contrast (identical on both pages, computed from live getComputedStyle):

| Pair | Ratio |
| --- | --- |
| heading on card | 17.26:1 |
| muted on card | 7.29:1 |
| heading on page bg | 15.80:1 |
| input border on card | 7.29:1 |
| input border on page bg | 6.67:1 |
| focus ring `#9A3412` on card | 7.31:1 |
| focus ring on page bg | 6.69:1 |
| white label on orange button | **5.18:1** (the minimum) |
| orange button on card (non-text) | 5.18:1 |

Focus: focusing an input changes the computed style from `outline: none` to
`rgb(154, 52, 18) solid 3px` with `outline-offset: 2px` — a real differing state on
every input, both pages, both widths (ring ≥ 3:1 on both adjacent backgrounds).

Error state (`/login`, 360, submit empty): two visible errors —
`ایمیل را وارد کنید.` and `رمز عبور را وارد کنید.` — each linked by
`aria-describedby` to its input (`login-email`, `login-password`), both inputs
`aria-invalid="true"`, focus moved to `login-email`. Server rejection (real 401)
renders `ایمیل یا رمز عبور نادرست است.` in the form-level alert. Both are text,
never colour alone (`⚠` glyph + text + `border-inline-start` accent).

Zero console errors in every cell. Stylesheets loaded: `tokens.css`, `base.css` only.
