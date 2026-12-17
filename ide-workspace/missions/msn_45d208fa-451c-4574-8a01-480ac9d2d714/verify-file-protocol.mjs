// REQ-single-file-artifact.AC-2, file:// half: open login.html from a file:// URL
// in headless Chromium, capture every request and console error, assert zero non-file
// requests and zero console errors, and re-check the form behaviour at 375x667 / 1280x800.
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";

const FILE = path.resolve("login.html");
const OUT = "artifacts";
const evidence = { target: pathToFileURL(FILE).href, checks: [] };
const check = (id, ok, detail) => { evidence.checks.push({ id, ok: Boolean(ok), detail }); return Boolean(ok); };

async function run(browser, width, height, tag) {
  const page = await browser.newPage();
  const requests = [];
  const consoleErrors = [];
  const pageErrors = [];
  page.on("request", (r) => requests.push({ url: r.url(), method: r.method(), type: r.resourceType() }));
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => pageErrors.push(String(e && e.message ? e.message : e)));

  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  const response = await page.goto(pathToFileURL(FILE).href, { waitUntil: "load" });

  const dom = await page.evaluate(() => {
    const form = document.getElementById("login-form");
    const email = document.getElementById("email");
    const password = document.getElementById("password");
    const btn = document.querySelector('button[type="submit"]');
    form.requestSubmit();
    const invalidAfterEmpty = [...document.querySelectorAll('[aria-invalid="true"]')].map((n) => n.id);
    const emailErr = document.getElementById("email-error").textContent;
    const passErr = document.getElementById("password-error").textContent;
    email.value = "a@b"; password.value = "12345678"; form.requestSubmit();
    const invalidEmailOnly = [...document.querySelectorAll('[aria-invalid="true"]')].map((n) => n.id);
    email.value = "user@example.com"; password.value = "abc"; form.requestSubmit();
    const invalidPassOnly = [...document.querySelectorAll('[aria-invalid="true"]')].map((n) => n.id);
    email.value = "user@example.com"; password.value = "12345678"; form.requestSubmit();
    const invalidAfterValid = [...document.querySelectorAll('[aria-invalid="true"]')].length;
    const errTextsAfterValid = [...document.querySelectorAll(".error")].map((n) => n.textContent);
    return {
      protocol: location.protocol,
      inlineScriptRan: typeof form.noValidate === "boolean",
      dir: {
        html: getComputedStyle(document.documentElement).direction,
        email: getComputedStyle(email).direction,
        password: getComputedStyle(password).direction
      },
      invalidAfterEmpty, emailErr, passErr, invalidEmailOnly, invalidPassOnly,
      invalidAfterValid, errTextsAfterValid,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      heights: {
        email: email.getBoundingClientRect().height,
        password: password.getBoundingClientRect().height,
        button: btn.getBoundingClientRect().height
      }
    };
  });

  const nonFileRequests = requests.filter((r) => !r.url.startsWith("file://"));
  check(`file-protocol.${tag}.status`, Boolean(response) && response.status() === 200, { status: response && response.status() });
  check(`file-protocol.${tag}.protocol`, dom.protocol === "file:", { protocol: dom.protocol });
  check(`file-protocol.${tag}.no-non-file-requests`, nonFileRequests.length === 0, { total: requests.length, nonFileRequests });
  check(`file-protocol.${tag}.no-console-errors`, consoleErrors.length === 0 && pageErrors.length === 0, { consoleErrors, pageErrors });
  check(`file-protocol.${tag}.inline-script-ran`, dom.inlineScriptRan === true, { inlineScriptRan: dom.inlineScriptRan });
  check(`file-protocol.${tag}.validation-empty-two-invalid`, dom.invalidAfterEmpty.length === 2, { invalidAfterEmpty: dom.invalidAfterEmpty, emailErr: dom.emailErr, passErr: dom.passErr });
  check(`file-protocol.${tag}.bad-email-only`, JSON.stringify(dom.invalidEmailOnly) === '["email"]', { invalidEmailOnly: dom.invalidEmailOnly });
  check(`file-protocol.${tag}.short-password-only`, JSON.stringify(dom.invalidPassOnly) === '["password"]', { invalidPassOnly: dom.invalidPassOnly });
  check(`file-protocol.${tag}.valid-clears`, dom.invalidAfterValid === 0 && dom.errTextsAfterValid.every((t) => t === ""), { invalidAfterValid: dom.invalidAfterValid, errTextsAfterValid: dom.errTextsAfterValid });
  check(`file-protocol.${tag}.direction`, dom.dir.html === "rtl" && dom.dir.email === "ltr" && dom.dir.password === "rtl", dom.dir);
  check(`file-protocol.${tag}.no-horizontal-overflow`, dom.scrollWidth <= dom.innerWidth, { scrollWidth: dom.scrollWidth, innerWidth: dom.innerWidth });
  check(`file-protocol.${tag}.tap-targets`, dom.heights.email >= 44 && dom.heights.password >= 44 && dom.heights.button >= 44, dom.heights);

  evidence[tag] = { requests, consoleErrors, pageErrors, dom };
  await page.close();
}

const browser = await puppeteer.launch({ args: chromium.args, executablePath: await chromium.executablePath(), headless: "shell" });
await run(browser, 375, 667, "mobile");
await run(browser, 1280, 800, "desktop");
await browser.close();

evidence.failed = evidence.checks.filter((c) => !c.ok).map((c) => c.id);
evidence.passed = evidence.checks.filter((c) => c.ok).length;
evidence.total = evidence.checks.length;
await fs.mkdir(OUT, { recursive: true });
await fs.writeFile(path.join(OUT, "file-protocol-evidence.json"), JSON.stringify(evidence, null, 2));
for (const c of evidence.checks) console.log(`${c.id} => ${c.ok ? "PASS" : "FAIL"} ${JSON.stringify(c.detail)}`);
console.log(JSON.stringify({ passed: evidence.passed, total: evidence.total, failed: evidence.failed }, null, 2));
process.exit(evidence.failed.length === 0 ? 0 : 1);
