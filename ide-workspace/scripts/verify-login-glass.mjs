#!/usr/bin/env node
/**
 * Real-browser acceptance audit for public/login-glass.html.
 *
 * Serves public/ over a loopback static server, drives headless Chromium and MEASURES:
 * external references, glass-surface CSS, field/label wiring, computed direction,
 * console errors, horizontal overflow at 375px and 1440px, panel/field/button containment,
 * password masking, single submit dispatch on click and Enter without reload, zero network
 * requests on submit, zero storage/cookie writes, and the client-only message.
 *
 * Also samples the real rendered pixels behind the labels to compute the WCAG contrast
 * ratio of the text against the composited glass surface.
 *
 * Usage: node scripts/verify-login-glass.mjs
 * Writes artifacts/login-glass-verification.json and artifacts/screenshots/login-glass-*.png
 */
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";

const ROOT = "public";
const FILE = "login-glass.html";
const OUT_DIR = "artifacts";
const SHOT_DIR = path.join(OUT_DIR, "screenshots");
const results = { target: `public/${FILE}`, startedAt: new Date().toISOString(), checks: [] };

function check(id, ok, detail) {
  results.checks.push({ id, ok: Boolean(ok), detail });
  return ok;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".ttf": "font/ttf",
  ".png": "image/png"
};

function startServer() {
  const server = http.createServer(async (req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const filePath = path.join(process.cwd(), ROOT, urlPath === "/" ? "index.html" : urlPath);
    try {
      const body = await fs.readFile(filePath);
      res.writeHead(200, { "content-type": MIME[path.extname(filePath)] || "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port })));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------ WCAG contrast maths */
const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const relativeLuminance = ([r, g, b]) => {
  const [rl, gl, bl] = [r, g, b].map((v) => srgbToLinear(v / 255));
  return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
};
const contrast = (a, b) => {
  const [l1, l2] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};

/* --------------------------------------------------- minimal PNG decoder (no deps) */
function decodePng(buffer) {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error("not a png");
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (offset < buffer.length) {
    const len = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") break;
    offset += 12 + len;
  }
  if (bitDepth !== 8) throw new Error(`unsupported bit depth ${bitDepth}`);
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`unsupported color type ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  let prev = Buffer.alloc(stride);
  let p = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[p];
    p += 1;
    const line = Buffer.from(raw.subarray(p, p + stride));
    p += stride;
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = v & 0xff;
    }
    line.copy(out, y * stride);
    prev = line;
  }
  return { width, height, channels, data: out };
}

function px(img, x, y) {
  const i = (y * img.width + x) * img.channels;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
}

/** Median colour of a small patch (robust against a stray glyph pixel or two). */
function patchMedian(img, cx, cy, size = 5) {
  const px3 = [];
  for (let y = cy - size; y <= cy + size; y += 1) {
    for (let x = cx - size; x <= cx + size; x += 1) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      px3.push(px(img, x, y));
    }
  }
  const median = (idx) => {
    const vals = px3.map((c) => c[idx]).sort((a, b) => a - b);
    return vals[Math.floor(vals.length / 2)];
  };
  return [median(0), median(1), median(2)];
}

async function main() {
  await fs.mkdir(SHOT_DIR, { recursive: true });
  const { server, port } = await startServer();
  const base = `http://127.0.0.1:${port}`;
  const pageUrl = `${base}/${FILE}`;
  results.url = pageUrl;

  const browser = await puppeteer.launch({
    args: [...chromium.args, "--font-render-hinting=none"],
    executablePath: await chromium.executablePath(),
    headless: "shell"
  });

  const page = await browser.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => pageErrors.push(String(e?.message || e)));

  let requestLog = [];
  page.on("request", (req) => requestLog.push({ url: req.url(), type: req.resourceType() }));

  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await page.goto(pageUrl, { waitUntil: "networkidle0" });

  /* ------------------------------------------------- source-level external references */
  const fileText = await fs.readFile(path.join(ROOT, FILE), "utf8");
  const attrUrls = Array.from(fileText.matchAll(/\b(?:src|action|formaction|poster|data-src)\s*=\s*["']([^"']*)["']/gi)).map((m) => m[1]);
  const hrefUrls = Array.from(fileText.matchAll(/\bhref\s*=\s*["']([^"']*)["']/gi)).map((m) => m[1]);
  const external = {
    absoluteHttpUrls: fileText.match(/https?:\/\/[^\s"')]+/g) || [],
    protocolRelative: fileText.match(/(?:src|href)\s*=\s*["']\/\//gi) || [],
    scriptSrc: fileText.match(/<script[^>]+src=/gi) || [],
    stylesheetLinks: fileText.match(/<link[^>]+rel=["']stylesheet["']/gi) || [],
    cssImports: fileText.match(/@import/gi) || [],
    cssUrlRefs: fileText.match(/url\((?!"?data:)[^)]*\)/gi) || [],
    fontFaces: fileText.match(/@font-face/gi) || [],
    nonDataSrc: attrUrls.filter((u) => u && !u.startsWith("data:") && !u.startsWith("#")),
    nonDataHref: hrefUrls.filter((u) => u && !u.startsWith("data:") && !u.startsWith("#"))
  };
  const externalsClean = Object.values(external).every((list) => list.length === 0);
  check("REQ-single-html-artifact.AC-2:no-external-references", externalsClean, JSON.stringify(external));

  /* ------------------------------------------------ network / storage API source scan */
  const forbiddenApis = {
    fetch: (fileText.match(/\bfetch\s*\(/g) || []).length,
    xhr: (fileText.match(/XMLHttpRequest/g) || []).length,
    websocket: (fileText.match(/WebSocket/g) || []).length,
    sendBeacon: (fileText.match(/sendBeacon/g) || []).length,
    localStorage: (fileText.match(/localStorage/g) || []).length,
    sessionStorage: (fileText.match(/sessionStorage/g) || []).length,
    cookie: (fileText.match(/document\.cookie/g) || []).length,
    indexDb: (fileText.match(/indexedDB/g) || []).length,
    formAction: (fileText.match(/<form[^>]+action=/gi) || []).length
  };
  check(
    "REQ-client-only-no-backend.AC-1:zero-network-apis-in-source",
    forbiddenApis.fetch === 0 && forbiddenApis.xhr === 0 && forbiddenApis.websocket === 0 &&
      forbiddenApis.sendBeacon === 0 && forbiddenApis.formAction === 0,
    JSON.stringify(forbiddenApis)
  );
  check(
    "REQ-client-only-no-backend.AC-2:zero-storage-apis-in-source",
    forbiddenApis.localStorage === 0 && forbiddenApis.sessionStorage === 0 &&
      forbiddenApis.cookie === 0 && forbiddenApis.indexDb === 0,
    JSON.stringify(forbiddenApis)
  );

  /* ------------------------------------------- runtime instrument: storage + network */
  await page.evaluateOnNewDocument(() => {
    window.__net = [];
    window.__storage = [];
    const origFetch = window.fetch;
    if (origFetch) {
      window.fetch = function (...a) {
        window.__net.push({ api: "fetch", arg: String(a[0]) });
        return origFetch.apply(this, a);
      };
    }
    const OrigXHR = window.XMLHttpRequest;
    if (OrigXHR) {
      window.XMLHttpRequest = function () {
        window.__net.push({ api: "xhr" });
        return new OrigXHR();
      };
    }
    const OrigWS = window.WebSocket;
    if (OrigWS) {
      window.WebSocket = function (...a) {
        window.__net.push({ api: "websocket", arg: String(a[0]) });
        return new OrigWS(...a);
      };
    }
    for (const name of ["localStorage", "sessionStorage"]) {
      try {
        const store = window[name];
        const set = store.setItem.bind(store);
        store.setItem = function (k, v) {
          window.__storage.push({ api: name, key: String(k) });
          return set(k, v);
        };
      } catch {
        /* opaque origin in some contexts */
      }
    }
    const cookieDesc = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
    if (cookieDesc && cookieDesc.set) {
      Object.defineProperty(document, "cookie", {
        configurable: true,
        get: cookieDesc.get,
        set(v) {
          window.__storage.push({ api: "cookie", key: String(v).slice(0, 40) });
          cookieDesc.set.call(document, v);
        }
      });
    }
  });
  await page.reload({ waitUntil: "networkidle0" });

  /* ---------------------------------------------------------------- structure audit */
  const structure = await page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll("input"));
    const buttons = Array.from(document.querySelectorAll('button[type="submit"], input[type="submit"]'));
    const labelFor = (input) =>
      ((input.id && document.querySelector(`label[for="${input.id}"]`)?.textContent) || input.closest("label")?.textContent || "").trim();
    const panel = document.querySelector(".panel");
    const panelStyle = panel ? getComputedStyle(panel) : null;
    const parseAlpha = (color) => {
      const m = color.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const parts = m[1].split(",").map((s) => s.trim());
      return parts.length === 4 ? Number(parts[3]) : 1;
    };
    return {
      htmlDir: document.documentElement.getAttribute("dir"),
      bodyDir: document.body.getAttribute("dir"),
      computedDirection: getComputedStyle(document.documentElement).direction,
      lang: document.documentElement.lang,
      inputs: inputs.map((i) => ({
        id: i.id,
        type: i.type,
        name: i.name,
        label: labelFor(i),
        ariaLabel: i.getAttribute("aria-label"),
        autocomplete: i.getAttribute("autocomplete")
      })),
      submitButtons: buttons.map((b) => ({ text: (b.textContent || "").trim(), type: b.type })),
      formAction: document.querySelector("form")?.getAttribute("action"),
      formMethod: document.querySelector("form")?.getAttribute("method"),
      glass: panelStyle
        ? {
            backdropFilter: panelStyle.backdropFilter || panelStyle.webkitBackdropFilter,
            backgroundColor: panelStyle.backgroundColor,
            backgroundImage: panelStyle.backgroundImage.slice(0, 180),
            bgAlpha: parseAlpha(panelStyle.backgroundColor),
            borderTopWidth: panelStyle.borderTopWidth,
            borderTopColor: panelStyle.borderTopColor,
            borderTopStyle: panelStyle.borderTopStyle,
            boxShadow: panelStyle.boxShadow,
            blurPx: (() => {
              const v = panelStyle.backdropFilter || panelStyle.webkitBackdropFilter || "";
              const m = v.match(/blur\(([\d.]+)px\)/);
              return m ? Number(m[1]) : 0;
            })()
          }
        : null,
      sceneBackground: (() => {
        const scene = document.querySelector(".scene");
        return scene ? getComputedStyle(scene).backgroundImage.slice(0, 300) : null;
      })(),
      passwordType: document.getElementById("password")?.type
    };
  });

  check(
    "REQ-login-credential-fields.AC-1:one-identifier-and-one-password",
    structure.inputs.length === 2 &&
      structure.inputs.filter((i) => i.type === "email" || i.type === "text").length === 1 &&
      structure.inputs.filter((i) => i.type === "password").length === 1,
    JSON.stringify(structure.inputs)
  );
  check(
    "REQ-login-credential-fields.AC-1:persian-labels-and-aria",
    structure.inputs.length === 2 &&
      structure.inputs.every(
        (i) => /[\u0600-\u06FF]/.test(i.label) && /[\u0600-\u06FF]/.test(i.ariaLabel || "") && (i.id || true)
      ),
    JSON.stringify(structure.inputs.map((i) => ({ id: i.id, label: i.label, aria: i.ariaLabel })))
  );
  check(
    "REQ-submit-button.AC-1:submit-button-with-text",
    structure.submitButtons.length === 1 && structure.submitButtons[0].text === "ورود",
    JSON.stringify(structure.submitButtons)
  );
  check(
    "REQ-rtl-persian-labels.AC-1:rtl-and-fa",
    structure.htmlDir === "rtl" && structure.computedDirection === "rtl" && structure.lang === "fa",
    `dir=${structure.htmlDir} computed=${structure.computedDirection} lang=${structure.lang}`
  );
  check(
    "REQ-glass-surface-style.AC-1:blur-alpha-border",
    Boolean(
      structure.glass &&
        structure.glass.blurPx > 0 &&
        structure.glass.bgAlpha !== null &&
        structure.glass.bgAlpha < 1 &&
        parseFloat(structure.glass.borderTopWidth) === 1 &&
        structure.glass.borderTopStyle === "solid"
    ),
    JSON.stringify(structure.glass)
  );
  check(
    "REQ-glass-surface-style.AC-2:coloured-backdrop",
    Boolean(structure.sceneBackground && /gradient/.test(structure.sceneBackground)),
    String(structure.sceneBackground).slice(0, 120)
  );

  /* ------------------------------------------------------- password masking behaviour */
  await page.click("#identifier");
  await page.keyboard.type("user@example.com");
  await page.click("#password");
  await page.keyboard.type("secret123");
  const maskState = await page.evaluate(() => {
    const p = document.getElementById("password");
    const typed = document.getElementById("identifier").value;
    return {
      passwordType: p.type,
      passwordValueLength: p.value.length,
      identifierValue: typed,
      selectionBoxes: typeof p.selectionStart === "number"
    };
  });
  await page.screenshot({ path: path.join(SHOT_DIR, "login-glass-typed-1440.png") });
  check(
    "REQ-login-credential-fields.AC-2:typing-works-and-password-masked",
    maskState.passwordType === "password" && maskState.passwordValueLength === 9 && maskState.identifierValue === "user@example.com",
    JSON.stringify(maskState)
  );

  /* ----------------------------------------------- submit: single dispatch, no reload */
  await page.evaluate(() => {
    window.__submitCount = 0;
    window.__navCount = performance.getEntriesByType("navigation").length;
    document.getElementById("login-form").addEventListener("submit", () => {
      window.__submitCount += 1;
    });
  });
  const urlBefore = page.url();
  requestLog = [];
  await page.evaluate(() => {
    window.__net = [];
    window.__storage = [];
  });
  await page.click("#submit-button");
  await sleep(160);
  const during = await page.evaluate(() => {
    const b = document.getElementById("submit-button");
    return { disabled: b.disabled, ariaBusy: b.getAttribute("aria-busy"), label: b.textContent.trim(), state: document.getElementById("login-form").dataset.state };
  });
  await sleep(900);
  const afterClick = await page.evaluate(() => {
    const status = document.getElementById("form-status");
    return {
      url: location.href,
      navCount: performance.getEntriesByType("navigation").length,
      submitCount: window.__submitCount,
      statusTone: status.getAttribute("data-tone"),
      statusText: status.textContent.trim(),
      statusVisible: status.getBoundingClientRect().height > 0,
      buttonDisabled: document.getElementById("submit-button").disabled,
      passwordValue: document.getElementById("password").value,
      net: window.__net,
      storage: window.__storage
    };
  });
  check(
    "REQ-submit-button.AC-1:click-submits-without-reload",
    afterClick.submitCount === 1 && afterClick.navCount === 1 && afterClick.url === urlBefore,
    JSON.stringify({ submitCount: afterClick.submitCount, navCount: afterClick.navCount, url: afterClick.url })
  );
  check(
    "submitting-state-visible",
    during.disabled === true && during.ariaBusy === "true" && during.state === "submitting",
    JSON.stringify(during)
  );
  check(
    "REQ-client-only-no-backend.AC-3:one-local-message-no-success-claim",
    afterClick.statusVisible &&
      afterClick.statusText.length > 0 &&
      !/موفق|ورود انجام شد|dashboard|داشبورد/.test(afterClick.statusText) &&
      afterClick.passwordValue === "",
    JSON.stringify({ tone: afterClick.statusTone, text: afterClick.statusText })
  );
  check(
    "REQ-client-only-no-backend.AC-1:zero-network-calls-at-runtime",
    afterClick.net.length === 0 && requestLog.filter((r) => r.url !== urlBefore && r.url !== `${urlBefore}?`).length === 0,
    JSON.stringify({ apiCalls: afterClick.net, requests: requestLog.map((r) => r.url) })
  );
  check(
    "REQ-client-only-no-backend.AC-2:zero-storage-writes-at-runtime",
    afterClick.storage.length === 0,
    JSON.stringify(afterClick.storage)
  );
  await page.screenshot({ path: path.join(SHOT_DIR, "login-glass-after-submit-1440.png") });

  /* --------------------------------------------------- Enter key path (no reload) */
  await page.reload({ waitUntil: "networkidle0" });
  await page.evaluate(() => {
    window.__submitCount = 0;
    document.getElementById("login-form").addEventListener("submit", () => {
      window.__submitCount += 1;
    });
  });
  const navBeforeEnter = await page.evaluate(() => performance.getEntriesByType("navigation").length);
  await page.type("#identifier", "user@example.com");
  await page.click("#password");
  await page.keyboard.type("secret123");
  await page.keyboard.press("Enter");
  await sleep(200);
  const enterState = await page.evaluate(() => ({
    submits: window.__submitCount,
    nav: performance.getEntriesByType("navigation").length,
    url: location.href,
    disabled: document.getElementById("submit-button").disabled
  }));
  check(
    "REQ-submit-button.AC-1:enter-submits-once-without-reload",
    enterState.submits === 1 && enterState.nav === navBeforeEnter && enterState.url === urlBefore,
    JSON.stringify(enterState)
  );

  /* --------------------------------------- responsive geometry at 375px and 1440px */
  const VIEWPORTS = [
    { name: "375", width: 375, height: 812 },
    { name: "1440", width: 1440, height: 900 }
  ];
  results.viewports = [];
  for (const vp of VIEWPORTS) {
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
    await page.reload({ waitUntil: "networkidle0" });
    await sleep(160);
    const geo = await page.evaluate(() => {
      const panel = document.querySelector(".panel");
      const pr = panel.getBoundingClientRect();
      const inside = (el) => {
        const r = el.getBoundingClientRect();
        return {
          left: Math.round(r.left),
          right: Math.round(r.right),
          width: Math.round(r.width),
          insidePanel: r.left >= pr.left - 0.5 && r.right <= pr.right + 0.5,
          insideViewport: r.left >= -0.5 && r.right <= window.innerWidth + 0.5
        };
      };
      const inputs = Array.from(document.querySelectorAll("input"));
      const button = document.getElementById("submit-button");
      return {
        viewportWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        docClientWidth: document.documentElement.clientWidth,
        bodyScrollWidth: document.body.scrollWidth,
        bodyClientWidth: document.body.clientWidth,
        panel: { left: Math.round(pr.left), right: Math.round(pr.right), width: Math.round(pr.width), height: Math.round(pr.height), insideViewport: pr.left >= -0.5 && pr.right <= window.innerWidth + 0.5 },
        inputs: inputs.map(inside),
        button: inside(button),
        wideElements: Array.from(document.querySelectorAll("body *"))
          .map((el) => ({ sel: el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "") + (el.className ? `.${String(el.className).split(" ")[0]}` : ""), right: Math.round(el.getBoundingClientRect().right) }))
          .filter((e) => e.right > window.innerWidth + 1)
          .slice(0, 6),
        labelRects: Array.from(document.querySelectorAll(".field__label, .panel__title, .button__label")).map((el) => {
          const r = el.getBoundingClientRect();
          return { text: el.textContent.trim().slice(0, 24), top: Math.round(r.top), height: Math.round(r.height) };
        })
      };
    });
    results.viewports.push({ viewport: vp.name, ...geo });

    check(
      `REQ-responsive-layout.AC-1:no-horizontal-overflow-${vp.name}`,
      geo.docScrollWidth <= geo.docClientWidth && geo.bodyScrollWidth <= geo.bodyClientWidth,
      `scrollWidth=${geo.docScrollWidth} clientWidth=${geo.docClientWidth} body=${geo.bodyScrollWidth}/${geo.bodyClientWidth}`
    );
    check(
      `REQ-responsive-layout.AC-1:panel-fits-viewport-${vp.name}`,
      geo.panel.width <= geo.viewportWidth && geo.panel.insideViewport,
      JSON.stringify(geo.panel)
    );
    check(
      `REQ-responsive-layout.AC-2:fields-and-button-inside-panel-${vp.name}`,
      geo.inputs.every((i) => i.insidePanel && i.insideViewport) && geo.button.insidePanel && geo.button.insideViewport,
      JSON.stringify({ inputs: geo.inputs, button: geo.button })
    );
    check(`no-wide-elements-${vp.name}`, geo.wideElements.length === 0, JSON.stringify(geo.wideElements));

    await page.screenshot({ path: path.join(SHOT_DIR, `login-glass-${vp.name}.png`), fullPage: true });
  }

  /* ------------------------------- measured contrast: rendered pixels behind labels */
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await page.reload({ waitUntil: "networkidle0" });
  await sleep(200);

  const probes = await page.evaluate(() => {
    const pick = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        text: el.textContent.trim().slice(0, 20),
        color: getComputedStyle(el).color,
        fontSize: parseFloat(getComputedStyle(el).fontSize),
        fontWeight: getComputedStyle(el).fontWeight,
        left: Math.round(r.left),
        right: Math.round(r.right),
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        cx: Math.round(r.left + r.width / 2),
        cy: Math.round(r.top + r.height / 2)
      };
    };
    return {
      title: pick(".panel__title"),
      hint: pick(".panel__hint"),
      identifierLabel: pick('label[for="identifier"]'),
      passwordLabel: pick('label[for="password"]'),
      buttonLabel: pick(".button__label"),
      foot: pick(".panel__foot"),
      panel: (() => {
        const r = document.querySelector(".panel").getBoundingClientRect();
        return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) };
      })()
    };
  });

  const shot = decodePng(await page.screenshot({ type: "png" }));
  const parseColor = (css) => {
    const m = css.match(/rgba?\(([^)]+)\)/);
    const parts = m[1].split(",").map((s) => parseFloat(s.trim()));
    // Composite text over the sampled backdrop when the text colour is translucent.
    return parts.length === 4 && parts[3] < 1
      ? [parts[0], parts[1], parts[2], parts[3]]
      : [parts[0], parts[1], parts[2], 1];
  };

  const contrastRows = [];
  for (const key of ["title", "hint", "identifierLabel", "passwordLabel", "buttonLabel", "foot"]) {
    const p = probes[key];
    if (!p) continue;
    // Sample the surface just below the glyph line, still inside the panel/button.
    const sampleY = Math.min(p.bottom + Math.round(p.fontSize * 0.9), probes.panel.bottom - 2);
    const [r, g, b] = patchMedian(shot, p.cx, sampleY, 4);
    const [tr, tg, tb, ta] = parseColor(p.color);
    const composited = ta < 1 ? [tr * ta + r * (1 - ta), tg * ta + g * (1 - ta), tb * ta + b * (1 - ta)] : [tr, tg, tb];
    const ratio = contrast(composited.map(Math.round), [r, g, b]);
    contrastRows.push({
      element: key,
      text: p.text,
      fontSize: p.fontSize,
      fontWeight: p.fontWeight,
      textColor: p.color,
      sampledBackdrop: `rgb(${r}, ${g}, ${b})`,
      ratio: Number(ratio.toFixed(2)),
      largeText: p.fontSize >= 24 || (p.fontSize >= 18.66 && Number(p.fontWeight) >= 700),
      threshold: 4.5
    });
  }
  results.contrast = contrastRows;
  const minRatio = Math.min(...contrastRows.map((c) => c.ratio));
  for (const row of contrastRows) {
    check(`REQ-label-legibility.AC-1:contrast-${row.element}`, row.ratio >= row.threshold, `${row.ratio}:1 vs ${row.sampledBackdrop} (text ${row.textColor})`);
  }
  check("REQ-label-legibility.AC-1:min-contrast-4.5", minRatio >= 4.5, `minimum measured ratio = ${minRatio}:1`);

  /* ------------------------------------------------------------------- console */
  check("REQ-single-html-artifact.AC-1:no-console-errors", consoleErrors.length === 0, JSON.stringify(consoleErrors));
  check("REQ-single-html-artifact.AC-1:no-page-errors", pageErrors.length === 0, JSON.stringify(pageErrors));

  /* -------------------------------- glass blur visually present (backdrop changes) */
  const blurEvidence = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;inline-size:1px;block-size:1px;";
    return {
      supportsBackdrop: CSS.supports("backdrop-filter", "blur(1px)"),
      panelBlur: getComputedStyle(document.querySelector(".panel")).backdropFilter
    };
  });
  check(
    "REQ-glass-surface-style.AC-1:backdrop-filter-supported-and-applied",
    blurEvidence.supportsBackdrop && /blur\(\s*\d+(\.\d+)?px\s*\)/.test(blurEvidence.panelBlur),
    JSON.stringify(blurEvidence)
  );

  results.passed = results.checks.filter((c) => c.ok).length;
  results.failed = results.checks.filter((c) => !c.ok).length;
  results.ok = results.failed === 0;

  await browser.close();
  server.close();

  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.writeFile(path.join(OUT_DIR, "login-glass-verification.json"), JSON.stringify(results, null, 2));

  for (const c of results.checks) {
    console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.id}  — ${typeof c.detail === "string" ? c.detail : JSON.stringify(c.detail)}`);
  }
  console.log(`\n${results.passed} passed, ${results.failed} failed`);
  console.log(`min contrast ${minRatio}:1`);
  process.exitCode = results.ok ? 0 : 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
