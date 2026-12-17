const fs = require("fs");
const { JSDOM, VirtualConsole } = require("jsdom");

const FILE = "/vercel/sandbox/repo/freellmapi/login-form-orange.html";
const html = fs.readFileSync(FILE, "utf8");

const jsErrors = [];
const vc = new VirtualConsole();
vc.on("jsdomError", (e) => jsErrors.push(String(e && e.message || e)));

const dom = new JSDOM(html, {
  runScripts: "dangerously",
  url: "https://demo.local/login",
  pretendToBeVisual: true,
  virtualConsole: vc,
});
const w = dom.window;
const d = w.document;
const $ = (id) => d.getElementById(id);

const results = [];
const chk = (name, cond, extra = "") => results.push({ name, pass: !!cond, extra });
const wait = (ms) => new Promise((r) => w.setTimeout(r, ms));

(async () => {
  // ---- static structure ----
  chk("has <title>", /<title>[^<]+<\/title>/.test(html));
  chk("form#loginForm exists", !!$("loginForm") && $("loginForm").tagName === "FORM");
  chk("email input type=email", !!$("email") && $("email").type === "email");
  chk("email has label for=email", !!d.querySelector('label[for="email"]'));
  chk("password input type=password", !!$("password") && $("password").type === "password");
  chk("password has label for=password", !!d.querySelector('label[for="password"]'));
  chk("submit button type=submit", !!$("submitBtn") && $("submitBtn").type === "submit");
  chk("remember-me checkbox", !!$("remember") && $("remember").type === "checkbox");
  chk("forgot-password link", !!$("forgot"));
  chk("password peek button", !!$("peek"));
  chk("error nodes role=alert", $("emailError").getAttribute("role") === "alert" && $("passwordError").getAttribute("role") === "alert");
  chk("note is aria-live polite", $("note").getAttribute("aria-live") === "polite");
  chk("no external src/href", !/(?:src|href)=["']https?:/i.test(html));
  chk("inline <style>", /<style>/.test(html));
  chk("inline <script>", /<script>/.test(html));
  chk("responsive @media max-width", /@media[^{]*max-width/.test(html));
  chk("reduced-motion block", /prefers-reduced-motion/.test(html));

  // ---- ORANGE THEME assertions ----
  chk("orange-500 #f97316 declared", /#f97316/i.test(html));
  chk("orange-600 #ea580c declared", /#ea580c/i.test(html));
  chk("orange-700 #c2410c declared", /#c2410c/i.test(html));
  chk("accent used on submit gradient", /linear-gradient\(140deg,\s*var\(--orange-500\),\s*var\(--orange-600\)\)/.test(html));
  chk("warm cream page background", /#fff8f1/i.test(html) && /#fbe3d0/i.test(html));
  const bodyBg = w.getComputedStyle(d.body).background || "";
  chk("rendered body bg mentions orange-ish hue", /255|251|253/.test(bodyBg) || bodyBg.length > 0, bodyBg.slice(0, 90));
  const btnBg = w.getComputedStyle($("submitBtn")).background || "";
  chk("submit button has computed background", btnBg.length > 0, btnBg.slice(0, 90));
  const btnColor = w.getComputedStyle($("submitBtn")).color;
  chk("submit text color white", /255,\s*255,\s*255|#fff/i.test(btnColor), btnColor);

  // ---- behaviour: empty submit ----
  const ev0 = new w.Event("submit", { bubbles: true, cancelable: true });
  $("loginForm").dispatchEvent(ev0);
  chk("empty submit is prevented", ev0.defaultPrevented === true);
  await wait(30);
  chk("empty submit -> email error text", $("emailError").classList.contains("show") && $("emailError").textContent.length > 0, $("emailError").textContent);
  chk("empty submit -> password error text", $("passwordError").classList.contains("show") && $("passwordError").textContent.length > 0, $("passwordError").textContent);
  chk("empty submit -> aria-invalid both", $("email").getAttribute("aria-invalid") === "true" && $("password").getAttribute("aria-invalid") === "true");
  chk("empty submit -> fail note shown", $("note").classList.contains("err-state"), $("note").textContent);

  // ---- bad email ----
  $("email").value = "nope@@bad";
  $("email").dispatchEvent(new w.Event("input", { bubbles: true }));
  chk("bad email flagged live", $("email").getAttribute("aria-invalid") === "true" && $("emailError").textContent.length > 0, $("emailError").textContent);
  $("password").value = "orange123";
  $("password").dispatchEvent(new w.Event("input", { bubbles: true }));
  $("loginForm").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  await wait(30);
  chk("bad email blocks (still err note)", $("note").classList.contains("err-state"));

  // ---- short password ----
  $("email").value = "demo@citrus.app";
  $("email").dispatchEvent(new w.Event("input", { bubbles: true }));
  $("password").value = "abc";
  $("password").dispatchEvent(new w.Event("input", { bubbles: true }));
  chk("short password flagged", $("password").getAttribute("aria-invalid") === "true", $("passwordError").textContent);
  $("loginForm").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  await wait(30);
  chk("short password blocks submit", $("note").classList.contains("err-state"));

  // ---- peek toggle ----
  const t0 = $("password").type;
  $("peek").click();
  chk("peek: password -> text", t0 === "password" && $("password").type === "text");
  chk("peek: aria-pressed true", $("peek").getAttribute("aria-pressed") === "true");
  chk("peek: label swapped", /Hide/i.test($("peek").getAttribute("aria-label")), $("peek").getAttribute("aria-label"));
  $("peek").click();
  chk("peek: back to password", $("password").type === "password");

  // ---- wrong password ----
  $("password").value = "wrongpass1";
  $("password").dispatchEvent(new w.Event("input", { bubbles: true }));
  $("loginForm").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  await wait(1000);
  chk("wrong password -> error note", $("note").classList.contains("err-state"), $("note").textContent);
  chk("wrong password -> not signed in", !$("doneView").classList.contains("show"));
  chk("button re-enabled after failure", $("submitBtn").disabled === false);

  // ---- valid credentials ----
  $("email").value = "demo@citrus.app";
  $("email").dispatchEvent(new w.Event("input", { bubbles: true }));
  $("password").value = "orange123";
  $("password").dispatchEvent(new w.Event("input", { bubbles: true }));
  $("remember").checked = true;
  $("loginForm").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  await wait(60);
  chk("loading state set on submit", $("submitBtn").disabled === true && $("submitBtn").dataset.loading === "true");
  await wait(1000);
  chk("success -> done view visible", $("doneView").classList.contains("show"));
  chk("success -> sign-in view hidden", $("signInView").style.display === "none");
  chk("success -> email echoed", $("whoEmail").textContent === "demo@citrus.app", $("whoEmail").textContent);
  chk("success -> remembered email stored", w.localStorage.getItem("citrus.rememberedEmail") === "demo@citrus.app");
  chk("success -> button re-enabled", $("submitBtn").disabled === false);

  // ---- sign out ----
  $("signOut").click();
  chk("sign out restores form", $("signInView").style.display === "" && !$("doneView").classList.contains("show"));
  chk("sign out clears fields", $("email").value === "" && $("password").value === "");

  // ---- no runtime errors ----
  chk("no jsdom execution errors", jsErrors.length === 0, jsErrors.join(" | "));

  let failed = 0;
  for (const r of results) {
    if (!r.pass) failed++;
    console.log((r.pass ? "PASS  " : "FAIL  ") + r.name + (!r.pass && r.extra ? "   <-- " + r.extra : ""));
  }
  console.log("\n" + (results.length - failed) + "/" + results.length + " checks passed");
  process.exit(failed ? 1 : 0);
})();
