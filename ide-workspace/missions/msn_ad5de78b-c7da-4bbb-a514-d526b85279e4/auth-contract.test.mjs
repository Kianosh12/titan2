import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8792;
const BASE = `http://127.0.0.1:${PORT}`;

const child = spawn(process.execPath, ["server.mjs"], {
  cwd: DIR,
  env: { ...process.env, PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});

let stderr = "";
child.stderr.on("data", (d) => (stderr += String(d)));

async function waitReady() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/`);
      if (r.status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server did not start: ${stderr}`);
}

const results = [];
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail });
}

try {
  await waitReady();

  let r = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: "demo@basles.ir", password: "Basles@123" }),
  });
  let j = await r.json();
  check("valid -> 200 JSON ok:true", r.status === 200 && j.ok === true, { status: r.status, body: j });

  r = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: "demo@basles.ir", password: "wrong-pass" }),
  });
  j = await r.json();
  check("wrong password -> 401", r.status === 401 && j.error === "invalid_credentials", { status: r.status, body: j });

  r = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: "nobody@basles.ir", password: "Basles@123" }),
  });
  j = await r.json();
  check("unknown user -> 401 same body", r.status === 401 && j.message === "شناسه کاربری یا رمز عبور نادرست است.", { status: r.status, body: j });

  r = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: "demo@basles.ir" }),
  });
  j = await r.json();
  check("missing password -> 400", r.status === 400 && j.error === "invalid_request", { status: r.status, body: j });

  r = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{bad",
  });
  j = await r.json();
  check("malformed JSON -> 400", r.status === 400 && j.error === "invalid_request", { status: r.status, body: j });

  r = await fetch(`${BASE}/api/auth/login`);
  j = await r.json();
  check("GET on login path -> 405", r.status === 405, { status: r.status, body: j });

  r = await fetch(`${BASE}/`);
  check("GET / serves index.html -> 200", r.status === 200 && (await r.text()).includes("ورود به بسلز"), { status: r.status });
} finally {
  child.kill("SIGTERM");
}

const failed = results.filter((x) => !x.pass);
console.log(JSON.stringify({ passed: failed.length === 0, results }, null, 2));
process.exit(failed.length === 0 ? 0 : 1);
