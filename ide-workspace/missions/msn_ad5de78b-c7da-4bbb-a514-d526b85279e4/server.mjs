import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import crypto from "node:crypto";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const DEMO_IDENTIFIER = process.env.BASLES_DEMO_IDENTIFIER || "demo@basles.ir";
const DEMO_PASSWORD = process.env.BASLES_DEMO_PASSWORD || "Basles@123";
const SALT = "basles-demo-salt";

function derive(password) {
  return crypto.scryptSync(String(password), SALT, 32);
}
const DEMO_HASH = derive(DEMO_PASSWORD);

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sameSecret(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

async function readBody(req, maxBytes = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error("payload_too_large"), { code: "PAYLOAD_TOO_LARGE" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function handleLogin(req, res) {
  let raw;
  try {
    raw = await readBody(req);
  } catch (err) {
    return sendJson(res, 413, { ok: false, error: "payload_too_large" });
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return sendJson(res, 400, { ok: false, error: "invalid_request", message: "بدنه درخواست معتبر نیست." });
  }

  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    typeof data.identifier !== "string" ||
    typeof data.password !== "string" ||
    data.identifier.trim().length === 0 ||
    data.password.length === 0
  ) {
    return sendJson(res, 400, { ok: false, error: "invalid_request", message: "شناسه کاربری و رمز عبور الزامی است." });
  }

  const identifier = data.identifier.trim();
  const identifierOk = sameSecret(identifier.toLowerCase(), DEMO_IDENTIFIER.toLowerCase());
  const passwordHash = derive(data.password);
  const passwordOk = crypto.timingSafeEqual(passwordHash, DEMO_HASH);

  if (!(identifierOk && passwordOk)) {
    return sendJson(res, 401, { ok: false, error: "invalid_credentials", message: "شناسه کاربری یا رمز عبور نادرست است." });
  }

  return sendJson(res, 200, { ok: true, user: { identifier: DEMO_IDENTIFIER } });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);

  if (url.pathname === "/api/auth/login") {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return sendJson(res, 405, { ok: false, error: "method_not_allowed" });
    }
    try {
      return await handleLogin(req, res);
    } catch {
      return sendJson(res, 500, { ok: false, error: "internal_error" });
    }
  }

  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    try {
      const html = await readFile(path.join(DIR, "index.html"));
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": html.length });
      return res.end(html);
    } catch {
      return sendJson(res, 500, { ok: false, error: "internal_error" });
    }
  }

  return sendJson(res, 404, { ok: false, error: "not_found" });
});

server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`basles-auth listening on http://127.0.0.1:${PORT}\n`);
});
