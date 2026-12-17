# داشبورد ساده — Simple dashboard form

Static, client-side-only dashboard with one Persian RTL form (3 fields).
No backend, no API route, no database, no router.

## Files
- `index.html` — single entry page, one `<form id="contact-form">`, `lang="fa" dir="rtl"`
- `styles.css` — logical (RTL-safe) layout, 44px minimum control height, 375px media query
- `app.js` — per-field required/format validation, `aria-invalid`, form-level alert, success state stating no server delivery
- `evidence.mjs` — Chromium driver that produced the evidence
- `evidence.json` — executed results
- `evidence-desktop-1280.png`, `evidence-phone-375.png` — rendered at both widths

## Run
    python3 -m http.server 4173 --bind 127.0.0.1
    # open http://127.0.0.1:4173/index.html

## Behaviour
- Empty submit → three field errors naming each field, `aria-invalid="true"`, no success element.
- Valid submit → confirmation text: «اطلاعات شما در این صفحه پذیرفته شد، اما به هیچ سروری ارسال نشد و هیچ‌جا ذخیره نشد — این فرم فقط سمت کاربر (client-side) است.»
- Nothing is stored anywhere; there is no network call in `app.js` or `index.html`.
