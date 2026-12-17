const http = require('http');
const fs = require('fs');

function get(p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: 8000, path: p, timeout: 4000 }, (res) => {
      let len = 0;
      res.on('data', (c) => (len += c.length));
      res.on('end', () => resolve({ path: p, status: res.statusCode, bytes: len }));
    });
    req.on('error', (e) => resolve({ path: p, error: String(e.message) }));
    req.on('timeout', () => { req.destroy(); resolve({ path: p, error: 'timeout' }); });
  });
}

(async () => {
  const paths = [
    '/',
    '/login.html',
    '/index.html',
    '/public/login.html',
    '/missions/msn_d03a9af7-c05e-4455-94a5-86081bf2d9bb/login.html',
    '/dashboard-form/',
    '/signup-fa.html',
  ];
  const results = [];
  for (const p of paths) results.push(await get(p));

  const procs = [];
  for (const pid of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const cmd = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').replace(/\u0000/g, ' ').trim();
      const cwd = fs.readlinkSync('/proc/' + pid + '/cwd');
      if (/8000|http|serve|static/i.test(cmd) && /node|python/i.test(cmd)) procs.push({ pid, cwd, cmd });
    } catch (e) { /* ignore */ }
  }

  console.log(JSON.stringify({ results, procs }, null, 2));
})();
