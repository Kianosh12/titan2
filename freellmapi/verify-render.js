"use strict";
// Rendered-layout verification for login.html at 360px (mobile) and 1440px (desktop)
// using real headless Chromium (playwright-core + host browser cache).
const { chromium } = require("playwright-core");
const fs = require("fs");
const path = require("path");

const EXEC = "/opt/pw-browsers/chromium-1248/chrome-linux64/chrome";
const FILE_URL = "file://" + path.join(__dirname, "login.html");

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log("PASS " + name); }
  else { failed++; console.log("FAIL " + name + (extra ? " — " + extra : "")); }
}

(async () => {
  const browser = await chromium.launch({
    executablePath: EXEC,
    args: ["--no-sandbox", "--disable-dev-shm-usage"]
  });

  for (const [label, width, height] of [["mobile-360", 360, 800], ["desktop-1440", 1440, 900]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const consoleErrors = [];
    page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
    page.on("pageerror", (e) => consoleErrors.push("pageerror: " + e.message));

    await page.goto(FILE_URL, { waitUntil: "load" });

    // Overflow audit: no horizontal scroll, elements stay inside the viewport.
    const audit = await page.evaluate(() => {
      const doc = document.scrollingElement || document.documentElement;
      const overflowX = doc.scrollWidth - doc.clientWidth;
      const offenders = [];
      const vw = doc.clientWidth;
      document.querySelectorAll("body *").forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
          offenders.push(el.tagName + "#" + (el.id || el.className) + " right=" + Math.round(r.right));
        }
      });
      const card = document.querySelector(".card");
      const cardRect = card ? card.getBoundingClientRect() : null;
      return {
        overflowX,
        offenders: offenders.slice(0, 8),
        cardWidth: cardRect ? Math.round(cardRect.width) : null,
        formVisible: !!document.getElementById("loginForm"),
        toggleVisible: !!document.getElementById("peek") && getComputedStyle(document.getElementById("peek")).display !== "none"
      };
    });

    check(label + ": no horizontal overflow (scrollWidth==clientWidth)", audit.overflowX <= 0, "overflowX=" + audit.overflowX);
    check(label + ": no element exceeds viewport", audit.offenders.length === 0, JSON.stringify(audit.offenders));
    check(label + ": card rendered within width", audit.cardWidth !== null && audit.cardWidth > 0 && audit.cardWidth <= width, "card=" + audit.cardWidth + "px vw=" + width);
    check(label + ": form visible", audit.formVisible);
    check(label + ": password toggle visible", audit.toggleVisible);
    check(label + ": no console errors", consoleErrors.length === 0, JSON.stringify(consoleErrors.slice(0, 3)));

    // Interaction probe at this width: toggle + validation error layout.
    await page.click("#peek");
    const t = await page.getAttribute("#password", "type");
    check(label + ": toggle flips type to text", t === "text");
    await page.click("#peek");
    await page.fill("#email", "bad");
    await page.click("#submitBtn");
    const errVisible = await page.evaluate(() => {
      const e = document.getElementById("emailError");
      return e.classList.contains("show") && e.getBoundingClientRect().height > 0;
    });
    check(label + ": inline error visible after invalid submit", errVisible);
    await page.screenshot({ path: path.join(__dirname, "screenshots", "login-" + label + "-error.png"), fullPage: false });

    // Success state probe.
    await page.fill("#email", "demo@citrus.app");
    await page.fill("#password", "orange123");
    await page.click("#submitBtn");
    await page.waitForSelector("#doneView.show", { timeout: 4000 });
    const who = await page.textContent("#whoEmail");
    check(label + ": success view shown with email", who === "demo@citrus.app", JSON.stringify(who));
    const overflowAfter = await page.evaluate(() => {
      const doc = document.scrollingElement || document.documentElement;
      return doc.scrollWidth - doc.clientWidth;
    });
    check(label + ": no horizontal overflow in success view", overflowAfter <= 0, "overflowX=" + overflowAfter);
    await page.screenshot({ path: path.join(__dirname, "screenshots", "login-" + label + "-success.png"), fullPage: false });

    // Clean state screenshot (fresh page).
    const clean = await browser.newPage({ viewport: { width, height } });
    await clean.goto(FILE_URL, { waitUntil: "load" });
    await clean.screenshot({ path: path.join(__dirname, "screenshots", "login-" + label + ".png"), fullPage: false });
    await clean.close();
    await page.close();
  }

  await browser.close();
  console.log("RESULT passed=" + passed + " failed=" + failed);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error("FATAL " + (e && (e.stack || e.message) || e)); process.exit(1); });
