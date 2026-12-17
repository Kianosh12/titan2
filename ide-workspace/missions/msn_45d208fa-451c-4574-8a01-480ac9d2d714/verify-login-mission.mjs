#!/usr/bin/env node
/**
 * Real-browser acceptance evidence for /login.html (mission t1).
 * Drives headless Chromium at 375x667 and 1280x800 and MEASURES every criterion.
 * Writes artifacts/login-mission-evidence.json and artifacts/screenshots/login-*.png
 */
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";

const FILE = "login.html";
const OUT = "artifacts";
const SHOTS = path.join(OUT, "screenshots");
const evidence = { target: FILE, checks: [] };

function check(id, ok, detail) {
  evidence.checks.push({ id, ok: Boolean(ok), detail });
  return Boolean(ok);
}

function startServer() {
  const server = http.createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    try {
      const body = await fs.readFile(path.join(process.cwd(), p === "/" ? FILE : p));
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(body);
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
    }
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, port: server.address().port })));
}

const PER = /[\u0600-\u06FF]/;

async function main() {
  await fs.mkdir(SHOTS, { recursive: true });

  /* ------------------------------------------------ static source-level evidence */
  const source = await fs.readFile(FILE, "utf8");
  const files = (await fs.readdir(process.cwd())).filter((f) => f.endsWith(".html"));
  const onDisk = await fs.readFile(FILE);
  const sha256 = crypto.createHash("sha256").update(onDisk).digest("hex");
  check("REQ-single-file-artifact.AC-1", source.length > 0, {
    file: FILE,
    chars: source.length,
    bytes: onDisk.length,
    sha256,
    bytesUnit: "bytes = on-disk UTF-8 size (Buffer.byteLength); chars = UTF-16 code units (source.length). Persian text is multi-byte, so chars < bytes is expected.",
    otherHtmlFilesInRoot: files.filter((f) => f !== FILE)
  });
  const externalRefs = [
    ...source.matchAll(/\bhttps?:\/\//g),
    ...source.matchAll(/["'(]\/\//g),
    ...source.matchAll(/@font-face/g)
  ].length;
  check("REQ-single-file-artifact.AC-2:no-external-refs", externalRefs === 0, { externalRefs });
  check("REQ-single-file-artifact.AC-3:inline-blocks", /<style>/.test(source) && /<script>/.test(source), {
    styleTags: (source.match(/<style>/g) || []).length,
    scriptTags: (source.match(/<script>/g) || []).length
  });
  const forbidden = ["fetch(", "XMLHttpRequest", "sendBeacon", "location =", "location=", "localStorage"];
  check(
    "REQ-no-authentication-claim.AC-1:no-network-or-navigation-api",
    forbidden.every((t) => !source.includes(t)),
    { scanned: forbidden, found: forbidden.filter((t) => source.includes(t)) }
  );

  const { server, port } = await startServer();
  const url = `http://127.0.0.1:${port}/${FILE}`;
  evidence.url = url;

  const browser = await puppeteer.launch({
    args: [...chromium.args, "--font-render-hinting=none"],
    executablePath: await chromium.executablePath(),
    headless: "shell"
  });
  const page = await browser.newPage();
  const consoleErrors = [];
  const requests = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  page.on("request", (r) => requests.push({ url: r.url(), method: r.method(), body: r.postData() || "" }));

  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await page.goto(url, { waitUntil: "networkidle0" });

  /* ------------------------------------------------------------ structure (1280) */
  const structure = await page.evaluate(() => {
    const q = (s) => document.querySelectorAll(s).length;
    const dirOf = (el) => (el ? getComputedStyle(el).direction : null);
    return {
      compatMode: document.compatMode,
      doctype: document.doctype ? document.doctype.name : null,
      htmlLang: document.documentElement.lang,
      htmlDir: document.documentElement.getAttribute("dir"),
      htmlDirection: getComputedStyle(document.documentElement).direction,
      emailCount: q('input[type="email"]'),
      passwordCount: q('input[type="password"]'),
      formNoValidate: document.getElementById("login-form").noValidate,
      formActionAttr: document.getElementById("login-form").getAttribute("action"),
      emailDir: dirOf(document.getElementById("email")),
      passwordDir: dirOf(document.getElementById("password")),
      labelDir: dirOf(document.querySelector('label[for="email"]')),
      labels: Array.from(document.querySelectorAll("label")).map((l) => ({ text: l.textContent.trim(), for: l.getAttribute("for") })),
      errorIds: Array.from(document.querySelectorAll(".error")).map((e) => e.id)
    };
  });
  check("structure:single-email-single-password", structure.emailCount === 1 && structure.passwordCount === 1, structure);
  check(
    "REQ-login-form-fields.AC-2:labels-for-persian",
    structure.labels.length === 2 &&
      structure.labels.every((l) => ["email", "password"].includes(l.for) && PER.test(l.text)),
    structure.labels
  );
  check("structure:novalidate-present", structure.formNoValidate === true, { noValidate: structure.formNoValidate });
  check("REQ-single-file-artifact.AC-3:chromium-parse", structure.compatMode === "CSS1Compat" && structure.doctype === "html", {
    compatMode: structure.compatMode,
    doctype: structure.doctype,
    consoleErrors
  });

  /* ------------------------------------------------- label click -> focus (1280) */
  await page.reload({ waitUntil: "networkidle0" });
  await page.click('label[for="email"]');
  const focusAfterEmailLabel = await page.evaluate(() => document.activeElement && document.activeElement.id);
  await page.reload({ waitUntil: "networkidle0" });
  await page.click('label[for="password"]');
  const focusAfterPasswordLabel = await page.evaluate(() => document.activeElement && document.activeElement.id);
  check(
    "REQ-login-form-fields.AC-3:label-click-focus",
    focusAfterEmailLabel === "email" && focusAfterPasswordLabel === "password",
    { afterEmailLabel: focusAfterEmailLabel, afterPasswordLabel: focusAfterPasswordLabel }
  );

  /* ------------------------------- accessible error wiring + note + direction (1280) */
  const a11y = await page.evaluate(() => {
    const ids = ["email", "password"];
    const wiring = ids.map((id) => {
      const input = document.getElementById(id);
      const ref = input.getAttribute("aria-describedby");
      const node = ref ? document.getElementById(ref) : null;
      return {
        id,
        describedBy: ref,
        nodeExists: Boolean(node),
        role: node && node.getAttribute("role"),
        ariaLive: node && node.getAttribute("aria-live"),
        insideOwnField: Boolean(node && node.closest(".field") && node.closest(".field").querySelector("input").id === id)
      };
    });
    const noteEl = document.getElementById("scope-note");
    const rect = noteEl.getBoundingClientRect();
    return {
      wiring,
      note: { text: noteEl.textContent.trim(), width: Math.round(rect.width), height: Math.round(rect.height), persian: /[\u0600-\u06FF]/.test(noteEl.textContent) },
      direction: {
        html: getComputedStyle(document.documentElement).direction,
        email: getComputedStyle(document.getElementById("email")).direction,
        password: getComputedStyle(document.getElementById("password")).direction,
        label: getComputedStyle(document.querySelector('label[for="email"]')).direction
      }
    };
  });
  check(
    "REQ-accessible-error-announcement.AC-1:describedby-alert",
    a11y.wiring.every((w) => w.nodeExists && (w.role === "alert" || ["polite", "assertive"].includes(w.ariaLive))),
    a11y.wiring
  );
  check("REQ-no-authentication-claim.AC-2:visible-persian-note", a11y.note.persian && a11y.note.width > 0 && a11y.note.height > 0, a11y.note);
  check(
    "REQ-rtl-direction.AC-1-2:computed-direction",
    structure.htmlLang === "fa" && structure.htmlDir === "rtl" && a11y.direction.html === "rtl" && a11y.direction.email === "ltr" && a11y.direction.password === "rtl" && a11y.direction.label === "rtl",
    a11y.direction
  );

  /* -------------------------------------------------------- validation matrix (1280) */
  async function submitWith(emailValue, passwordValue) {
    await page.evaluate(
      (e, p) => {
        const ei = document.getElementById("email");
        const pi = document.getElementById("password");
        ei.value = e;
        pi.value = p;
        ei.dispatchEvent(new Event("input", { bubbles: true }));
        pi.dispatchEvent(new Event("input", { bubbles: true }));
        document.getElementById("submit-button").click();
      },
      emailValue,
      passwordValue
    );
    await new Promise((r) => setTimeout(r, 60));
    return page.evaluate(() => ({
      emailError: document.getElementById("email-error").textContent,
      passwordError: document.getElementById("password-error").textContent,
      invalidFields: Array.from(document.querySelectorAll("[aria-invalid='true']")).map((el) => el.id),
      errorNodeCount: document.querySelectorAll(".error").length,
      href: location.href,
      bodyText: document.body.innerText,
      storage: Object.keys(localStorage).length + Object.keys(sessionStorage).length
    }));
  }

  const emptyCase = await submitWith("", "");
  check("REQ-client-side-validation.AC-1:empty-two-invalid", emptyCase.invalidFields.length === 2, emptyCase.invalidFields);
  check(
    "REQ-persian-error-messages.AC-1:both-errors-persian",
    PER.test(emptyCase.emailError) && PER.test(emptyCase.passwordError),
    { emailError: emptyCase.emailError, passwordError: emptyCase.passwordError }
  );
  check(
    "REQ-persian-error-messages.AC-2:distinct-and-adjacent",
    emptyCase.emailError !== emptyCase.passwordError && a11y.wiring.every((w) => w.insideOwnField),
    { emailError: emptyCase.emailError, passwordError: emptyCase.passwordError }
  );
  check(
    "REQ-persian-error-messages.AC-3:no-latin-browser-strings",
    !/(Please|fill out this field|include an)/i.test(emptyCase.bodyText),
    { latinBrowserStrings: emptyCase.bodyText.match(/(Please|fill out this field|include an)/gi) }
  );
  check("REQ-accessible-error-announcement.AC-3:no-duplicate-error-nodes", emptyCase.errorNodeCount === 2, { errorNodeCount: emptyCase.errorNodeCount });

  const secondInvalid = await submitWith("", "");
  check(
    "REQ-accessible-error-announcement.AC-3b:no-node-growth",
    secondInvalid.errorNodeCount === emptyCase.errorNodeCount,
    { first: emptyCase.errorNodeCount, second: secondInvalid.errorNodeCount }
  );

  const badEmail = await submitWith("a@b", "abcdefgh");
  check("REQ-client-side-validation.AC-2a:bad-email-only", JSON.stringify(badEmail.invalidFields) === JSON.stringify(["email"]), badEmail);

  const shortPassword = await submitWith("user@example.com", "abc");
  check("REQ-client-side-validation.AC-2b:short-password-only", JSON.stringify(shortPassword.invalidFields) === JSON.stringify(["password"]), shortPassword);

  const requestsBefore = requests.length;
  const validCase = await submitWith("user@example.com", "abcdefgh");
  const requestsDuring = requests.slice(requestsBefore);
  check(
    "REQ-valid-submit-clears-errors.AC-1:errors-cleared",
    validCase.emailError === "" && validCase.passwordError === "" && validCase.invalidFields.length === 0,
    validCase
  );
  check(
    "REQ-valid-submit-clears-errors.AC-2:no-navigation-no-leak",
    validCase.href === url && requestsDuring.filter((r) => r.body.includes("abcdefgh")).length === 0,
    { href: validCase.href, requestsDuringSubmit: requestsDuring }
  );
  check(
    "REQ-no-authentication-claim.AC-3:no-success-claim",
    !/(ورود موفق|خوش آمدید)/.test(validCase.bodyText) && validCase.storage === 0,
    { successClaimMatch: validCase.bodyText.match(/(ورود موفق|خوش آمدید)/g), storageKeys: validCase.storage }
  );

  /* ------------------------------------------------------ keyboard focus ring (1280) */
  await page.evaluate(() => document.getElementById("email").focus());
  const readStop = () =>
    page.evaluate(() => {
      const a = document.activeElement;
      return { id: a.id, tag: a.tagName, outlineStyle: getComputedStyle(a).outlineStyle, outlineWidth: getComputedStyle(a).outlineWidth };
    });
  const tabStops = [await readStop()];
  await page.keyboard.press("Tab");
  tabStops.push(await readStop());
  await page.keyboard.press("Tab");
  tabStops.push(await readStop());
  check(
    "REQ-accessible-error-announcement.AC-2:focus-outline",
    tabStops.length === 3 && tabStops.every((s) => s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0),
    tabStops
  );

  /* ------------------------------------------------------------ measurements at 1280 */
  const deskBefore = await page.evaluate(() => {
    const card = document.getElementById("login-card");
    return { cardWidth: Math.round(card.getBoundingClientRect().width), cardHeight: Math.round(card.getBoundingClientRect().height), innerWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth };
  });
  await submitWith("", "");
  const deskAfter = await page.evaluate(() => {
    const card = document.getElementById("login-card");
    return { cardHeight: Math.round(card.getBoundingClientRect().height), scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth };
  });
  check(
    "REQ-responsive-mobile-and-desktop.AC-3:desktop-card",
    deskBefore.cardWidth < deskBefore.innerWidth * 0.7 && deskAfter.scrollWidth <= deskAfter.innerWidth,
    { before: deskBefore, after: deskAfter, heightDelta: deskAfter.cardHeight - deskBefore.cardHeight }
  );
  await page.screenshot({ path: path.join(SHOTS, "login-1280x800.png") });

  /* ------------------------------------------------------------------ 375x667 pass */
  await page.setViewport({ width: 375, height: 667, deviceScaleFactor: 1 });
  await page.reload({ waitUntil: "networkidle0" });
  const mobileBefore = await page.evaluate(() => {
    const card = document.getElementById("login-card").getBoundingClientRect();
    return { cardHeight: Math.round(card.height), cardWidth: Math.round(card.width), innerWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth };
  });
  await submitWith("", "");
  const mobile = await page.evaluate(() => {
    const card = document.getElementById("login-card").getBoundingClientRect();
    const label = document.querySelector('label[for="email"]').getBoundingClientRect();
    const emailRect = document.getElementById("email").getBoundingClientRect();
    const overflow = Array.from(document.querySelectorAll("body *"))
      .map((el) => ({ tag: el.tagName + (el.id ? "#" + el.id : ""), r: el.getBoundingClientRect() }))
      .filter((x) => x.r.right > window.innerWidth + 0.5 || x.r.left < -0.5)
      .map((x) => x.tag);
    const h = (id) => Math.round(document.getElementById(id).getBoundingClientRect().height);
    return {
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      elementsOutsideViewport: overflow,
      cardHeightAfterErrors: Math.round(card.height),
      cardRight: Math.round(card.right),
      cardLeft: Math.round(card.left),
      labelCenterX: Math.round(label.left + label.width / 2),
      fieldCenterX: Math.round(emailRect.left + emailRect.width / 2),
      heights: { email: h("email"), password: h("password"), button: h("submit-button") },
      fontSizes: {
        email: getComputedStyle(document.getElementById("email")).fontSize,
        password: getComputedStyle(document.getElementById("password")).fontSize
      },
      dir: {
        html: getComputedStyle(document.documentElement).direction,
        email: getComputedStyle(document.getElementById("email")).direction,
        password: getComputedStyle(document.getElementById("password")).direction
      }
    };
  });
  check(
    "REQ-responsive-mobile-and-desktop.AC-1:no-horizontal-overflow",
    mobile.scrollWidth <= mobile.innerWidth && mobile.elementsOutsideViewport.length === 0,
    { innerWidth: mobile.innerWidth, scrollWidth: mobile.scrollWidth, outside: mobile.elementsOutsideViewport }
  );
  check(
    "REQ-responsive-mobile-and-desktop.AC-2:tap-targets-and-font",
    mobile.heights.email >= 44 && mobile.heights.password >= 44 && mobile.heights.button >= 44 && parseFloat(mobile.fontSizes.email) >= 16 && parseFloat(mobile.fontSizes.password) >= 16,
    { heights: mobile.heights, fontSizes: mobile.fontSizes }
  );
  check(
    "REQ-rtl-direction.AC-3:rtl-block-alignment",
    mobile.cardRight > mobile.cardLeft && Math.abs(mobile.labelCenterX - mobile.fieldCenterX) < 24,
    { cardRight: mobile.cardRight, cardLeft: mobile.cardLeft, labelCenterX: mobile.labelCenterX, fieldCenterX: mobile.fieldCenterX }
  );
  evidence.mobile = mobile;
  evidence.desktop = { before: deskBefore, after: deskAfter, heightDelta: deskAfter.cardHeight - deskBefore.cardHeight, heightDeltaMobile: mobile.cardHeightAfterErrors - mobileBefore.cardHeight };
  await page.screenshot({ path: path.join(SHOTS, "login-375x667.png") });

  evidence.consoleErrors = consoleErrors;
  evidence.requestCount = requests.length;
  evidence.requests = requests.map((r) => ({ url: r.url, method: r.method, hasBody: r.body.length > 0 }));
  evidence.failed = evidence.checks.filter((c) => !c.ok).map((c) => c.id);
  evidence.passed = evidence.checks.filter((c) => c.ok).length;
  evidence.total = evidence.checks.length;

  await browser.close();
  server.close();
  await fs.writeFile(path.join(OUT, "login-mission-evidence.json"), JSON.stringify(evidence, null, 2));
  for (const c of evidence.checks) {
    console.log(`${c.id} => ${c.ok ? "PASS" : "FAIL"} ${JSON.stringify(c.detail)}`);
  }
  console.log(JSON.stringify({ passed: evidence.passed, total: evidence.total, failed: evidence.failed, sha256, bytes: onDisk.length }, null, 2));
  process.exit(evidence.failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("HARNESS ERROR", err);
  process.exit(2);
});
