# Defect 9 — the invoice success-banner check sampled the DOM too early

## What happened

A later re-run of `npm run test:write-flow` produced `TOTAL 33 · PASS 32 · FAIL 1` with:

```
FAIL invoice.create.successBanner => {"banner":"","errors":[],"party":"1"}
```

while `invoice.create.viaForm` passed and `invoice.create.viaApi` cross-checked the same invoice at
HTTP level (`201`, `total_minor 400000`).

## Cause

In `scripts/write-flow.mjs`, not in the application. The harness polled `/api/invoices` until the
row existed, then read `#form-invoice .form__banner` in a single `page.evaluate`. The row can be
committed before the browser's own `fetch` promise resolves and repaints the banner, so the check
occasionally sampled an empty banner while the invoice had in fact been created.

## Fix

The banner is now read through `pollUntil` until it carries text or an inline error, with a single
re-read as a fallback, and the check detail records `expectedNumber` so a mismatch is visible. A
submit that genuinely never renders a banner now times out and fails instead of being reported as
an empty string.

```js
const readBanner = () => page.evaluate(() => { /* banner + inline errors + party */ });
const bannerText = await pollUntil(async () => {
  const seen = await readBanner().catch(() => null);
  if (!seen) return null;
  return (seen.banner || seen.errors.length) ? seen : null;
}, 8000) || await readBanner();
```

## Verification after the fix

Three consecutive runs, all clean:

```
TOTAL 33 · PASS 33 · FAIL 0
TOTAL 33 · PASS 33 · FAIL 0
TOTAL 33 · PASS 33 · FAIL 0
```

The recorded check now reads:

```
invoice.create.successBanner ->
{"banner":"فاکتور INV-UI-161417 ثبت شد.","errors":[],"party":"1","expectedNumber":"INV-UI-161417"}
```

This is the ninth defect that running the suite surfaced, and the first one introduced by the test
code itself rather than by the UI.
