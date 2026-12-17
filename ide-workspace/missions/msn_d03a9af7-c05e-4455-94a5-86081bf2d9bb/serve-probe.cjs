const http = require('http');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, 'login.html'));
const targets = [
  '/tmp/freepi-workspace/public/login.html',
  '/tmp/freepi-workspace/staging/login.html',
  '/tmp/freepi-workspace/login.html',
];
const copied = [];
for (const t of targets) {
  try {
    fs.mkdirSync(path.dirname(t), { recursive: true });
    fs.writeFileSync(t, src);
    copied.push({ target: t, bytes: fs.statSync(t).size });
  } catch (e) {
    copied.push({ target: t, error: String(e.message) });
  }
}

function get(p, wantHeaders) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: 8000, path: p, timeout: 4000 }, (res) => {
      let len = 0;
      res.on('data', (c) => (len += c.length));
      res.on('end', () => resolve(wantHeaders
        ? { path: p, status: res.statusCode, location: res.headers.location || null, type: res.headers['content-type'] || null }
        : { path: p, status: res.statusCode, bytes: len, type: res.headers['content-type'] || null }));
    });
    req.on('error', (e) => resolve({ path: p, error: String(e.message) }));
    req.on('timeout', () => { req.destroy(); resolve({ path: p, error: 'timeout' }); });
  });
}

(async () => {
  const rootHeaders = await get('/', true);
  const after = [];
  for (const p of ['/login.html', '/public/login.html', '/staging/login.html']) after.push(await get(p));
  console.log(JSON.stringify({ copied, rootHeaders, after }, null, 2));
})();
