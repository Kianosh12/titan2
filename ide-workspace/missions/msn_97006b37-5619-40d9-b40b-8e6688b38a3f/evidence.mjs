import puppeteer from "/tmp/freepi-workspace/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js";
import fs from "node:fs";

const URL = "http://127.0.0.1:4173/index.html";
const CHROME = "/opt/pw-browsers/chromium-1248/chrome-linux64/chrome";
const OUT = {};

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: "new",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

const page = await browser.newPage();
const consoleErrors = [];
page.on("console", (m) => {
  if (m.type() === "error") consoleErrors.push(m.text());
});
page.on("pageerror", (e) => consoleErrors.push("pageerror: " + e.message));

const resp = await page.goto(URL, { waitUntil: "networkidle0" });
OUT.http = { status: resp.status(), contentType: resp.headers()["content-type"] };
OUT.title = await page.title();

// --- desktop width 1280 ---
await page.setViewport({ width: 1280, height: 900 });
await page.goto(URL, { waitUntil: "networkidle0" });

OUT.desktop = await page.evaluate(() => {
  const controls = [...document.querySelectorAll("input, textarea")];
  const labelled = controls.map((c) => {
    const lab = c.labels && c.labels.length ? c.labels[0].textContent.trim() : "";
    const aria = c.getAttribute("aria-label") || "";
    return { id: c.id, label: lab || aria, editable: !c.disabled && !c.readOnly };
  });
  const labels = [...document.querySelectorAll("label, h1, h2")].map((n) => {
    const cs = getComputedStyle(n);
    return { text: n.textContent.trim().slice(0, 40), align: cs.textAlign, dir: cs.direction };
  });
  const heights = controls.map((c) => Math.round(c.getBoundingClientRect().height));
  return {
    dir: document.documentElement.dir,
    computedDir: getComputedStyle(document.documentElement).direction,
    formCount: document.querySelectorAll("form").length,
    controlCount: controls.length,
    labelled,
    allLabelled: labelled.every((l) => l.label.length > 0),
    allEditable: labelled.every((l) => l.editable),
    heights,
    minHeight: Math.min(...heights),
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    innerWidth: window.innerWidth,
    labels,
  };
});

// write/read back each field
OUT.writeReadBack = await page.evaluate(() => {
  const out = [];
  for (const c of document.querySelectorAll("input, textarea")) {
    const probe = "probe-" + c.id;
    const setter = Object.getOwnPropertyDescriptor(
      c instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
      "value"
    ).set;
    setter.call(c, probe);
    c.dispatchEvent(new Event("input", { bubbles: true }));
    out.push({ id: c.id, wrote: probe, read: c.value, match: c.value === probe });
  }
  return out;
});

// empty submit -> rejection
await page.reload({ waitUntil: "networkidle0" });
await page.evaluate(() => document.getElementById("contact-form").requestSubmit());
await new Promise((r) => setTimeout(r, 150));
OUT.emptySubmit = await page.evaluate(() => {
  const errs = [...document.querySelectorAll(".field__error")]
    .filter((e) => !e.hidden && e.textContent.trim())
    .map((e) => e.textContent.trim());
  const invalid = [...document.querySelectorAll("[aria-invalid='true']")].map((e) => e.id);
  const success = document.getElementById("success-message");
  const formStatus = document.getElementById("form-status");
  return {
    errors: errs,
    errorCount: errs.length,
    invalidControls: invalid,
    formStatusVisible: !formStatus.hidden,
    formStatusText: formStatus.textContent.trim(),
    successVisible: !success.hidden,
    successText: success.textContent.trim(),
  };
});

// valid submit -> confirmation
await page.evaluate(() => {
  const set = (id, val) => {
    const el = document.getElementById(id);
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, val);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  set("full-name", "سارا محمدی");
  set("email", "sara@example.com");
  set("message", "این یک پیام آزمایشی برای بررسی فرم است.");
});
await page.evaluate(() => document.getElementById("contact-form").requestSubmit());
await new Promise((r) => setTimeout(r, 150));
OUT.validSubmit = await page.evaluate(() => {
  const success = document.getElementById("success-message");
  const errs = [...document.querySelectorAll(".field__error")].filter(
    (e) => !e.hidden && e.textContent.trim()
  );
  return {
    successVisible: !success.hidden,
    successText: success.textContent.trim(),
    errorCount: errs.length,
    mentionsClientSide:
      /client-side|سمت کاربر/.test(success.textContent) &&
      /سرور|server/.test(success.textContent),
  };
});

// screenshots + narrow width
await page.reload({ waitUntil: "networkidle0" });
await page.setViewport({ width: 1280, height: 900 });
await new Promise((r) => setTimeout(r, 200));
await page.screenshot({ path: "/tmp/freepi-workspace/dashboard-form/evidence-desktop-1280.png", fullPage: true });

await page.setViewport({ width: 375, height: 812 });
await new Promise((r) => setTimeout(r, 250));
OUT.phone = await page.evaluate(() => {
  const controls = [...document.querySelectorAll("input, textarea")];
  return {
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    heights: controls.map((c) => Math.round(c.getBoundingClientRect().height)),
    minHeight: Math.min(...controls.map((c) => Math.round(c.getBoundingClientRect().height))),
    dir: document.documentElement.dir,
  };
});
await page.screenshot({ path: "/tmp/freepi-workspace/dashboard-form/evidence-phone-375.png", fullPage: true });

OUT.consoleErrors = consoleErrors;

fs.writeFileSync(
  "/tmp/freepi-workspace/dashboard-form/evidence.json",
  JSON.stringify(OUT, null, 2)
);
console.log(JSON.stringify(OUT, null, 2));
await browser.close();
