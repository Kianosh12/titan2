"use strict";
// DOM-level verification for login.html (jsdom). Exit code 0 = all checks passed.
const fs = require("fs");
const path = require("path");

let JSDOM;
try {
  JSDOM = require("jsdom").JSDOM;
} catch (e) {
  console.error("FATAL: jsdom not installed — " + e.message);
  process.exit(2);
}

const html = fs.readFileSync(path.join(__dirname, "login.html"), "utf8");
const network = { fetch: 0, xhr: 0 };

const dom = new JSDOM(html, {
  url: "http://localhost/login.html",
  runScripts: "dangerously",
  pretendToBeVisual: true,
  beforeParse(window) {
    // Instrument network surfaces so "no network request" is measurable.
    window.fetch = function () { network.fetch++; return Promise.reject(new Error("blocked-by-test")); };
    function FakeXHR() { network.xhr++; }
    FakeXHR.prototype.open = function () {};
    FakeXHR.prototype.send = function () {};
    window.XMLHttpRequest = FakeXHR;
  }
});

const { window } = dom;
const { document } = window;

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log("PASS " + name); }
  else { failed++; console.log("FAIL " + name + (extra ? " — " + extra : "")); }
}
function fireInput(el) { el.dispatchEvent(new window.Event("input", { bubbles: true })); }
function submitForm() {
  const form = document.getElementById("loginForm");
  form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const email = document.getElementById("email");
  const password = document.getElementById("password");
  const emailError = document.getElementById("emailError");
  const passwordError = document.getElementById("passwordError");
  const peek = document.getElementById("peek");
  const submitBtn = document.getElementById("submitBtn");
  const doneView = document.getElementById("doneView");
  const signInView = document.getElementById("signInView");
  const whoEmail = document.getElementById("whoEmail");
  const signOut = document.getElementById("signOut");

  // --- Structure ---
  check("exactly one <form>", document.querySelectorAll("form").length === 1);
  check("email label associated", !!document.querySelector('label[for="email"]'));
  check("password label associated", !!document.querySelector('label[for="password"]'));
  check("submit button has type=submit", submitBtn.getAttribute("type") === "submit");
  check("email error node has role=alert", emailError.getAttribute("role") === "alert");
  check("password error node has role=alert", passwordError.getAttribute("role") === "alert");

  // --- Password toggle ---
  check("password initially type=password", password.type === "password");
  check("peek initially aria-pressed=false", peek.getAttribute("aria-pressed") === "false");
  peek.click();
  check("toggle 1: type becomes text", password.type === "text");
  check("toggle 1: aria-pressed=true", peek.getAttribute("aria-pressed") === "true");
  check("toggle 1: aria-label=Hide password", peek.getAttribute("aria-label") === "Hide password");
  peek.click();
  check("toggle 2: type back to password", password.type === "password");
  check("toggle 2: aria-pressed=false", peek.getAttribute("aria-pressed") === "false");
  check("toggle 2: aria-label=Show password", peek.getAttribute("aria-label") === "Show password");

  // --- Empty submit ---
  submitForm();
  check("empty submit: email error shown", emailError.classList.contains("show") && emailError.textContent.length > 0, JSON.stringify(emailError.textContent));
  check("empty submit: email aria-invalid=true", email.getAttribute("aria-invalid") === "true");
  check("empty submit: password error shown", passwordError.classList.contains("show") && passwordError.textContent.length > 0, JSON.stringify(passwordError.textContent));
  check("empty submit: password aria-invalid=true", password.getAttribute("aria-invalid") === "true");
  check("empty submit: no navigation (form still present)", document.getElementById("loginForm") !== null);

  // --- Invalid email ---
  email.value = "not-an-email";
  fireInput(email);
  submitForm();
  check("invalid email: message mentions valid email", /valid email/i.test(emailError.textContent), JSON.stringify(emailError.textContent));
  check("invalid email: aria-invalid=true", email.getAttribute("aria-invalid") === "true");

  // --- Errors clear when corrected ---
  email.value = "demo@citrus.app";
  fireInput(email);
  check("email error cleared on corrected input", !emailError.classList.contains("show") && emailError.textContent === "");
  check("email aria-invalid removed after fix", !email.hasAttribute("aria-invalid"));

  // --- Short password ---
  password.value = "short";
  fireInput(password);
  submitForm();
  check("short password: error mentions 8 characters", /8 characters/.test(passwordError.textContent), JSON.stringify(passwordError.textContent));
  check("short password: aria-invalid=true", password.getAttribute("aria-invalid") === "true");

  // --- Valid submit → loading → success ---
  password.value = "orange123";
  fireInput(password);
  check("password error cleared after fix", !passwordError.classList.contains("show") && passwordError.textContent === "");
  submitForm();
  check("loading: submit disabled", submitBtn.disabled === true);
  check("loading: aria-busy=true", submitBtn.getAttribute("aria-busy") === "true");
  await wait(1100);
  check("success: doneView shown", doneView.classList.contains("show"));
  check("success: sign-in view hidden", signInView.style.display === "none");
  check("success: signed-in email rendered", whoEmail.textContent === "demo@citrus.app", JSON.stringify(whoEmail.textContent));

  // --- Sign out ---
  signOut.click();
  check("sign-out: success view hidden", !doneView.classList.contains("show"));
  check("sign-out: form fields cleared", email.value === "" && password.value === "");
  check("sign-out: form visible again", signInView.style.display === "");
  check("sign-out: toggle reset (type=password, aria-pressed=false)",
        password.type === "password" && peek.getAttribute("aria-pressed") === "false");

  // --- Wrong password → inline error, no success ---
  email.value = "demo@citrus.app"; fireInput(email);
  password.value = "wrongpass1"; fireInput(password);
  submitForm();
  await wait(1100);
  check("wrong password: inline error shown", /Incorrect password/i.test(passwordError.textContent), JSON.stringify(passwordError.textContent));
  check("wrong password: no success view", !doneView.classList.contains("show"));

  // --- No network calls ---
  check("no fetch calls issued", network.fetch === 0, "fetch=" + network.fetch);
  check("no XHR calls issued", network.xhr === 0, "xhr=" + network.xhr);

  console.log("RESULT passed=" + passed + " failed=" + failed + " fetch=" + network.fetch + " xhr=" + network.xhr);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error("FATAL " + (e && (e.stack || e.message) || e)); process.exit(1); });
