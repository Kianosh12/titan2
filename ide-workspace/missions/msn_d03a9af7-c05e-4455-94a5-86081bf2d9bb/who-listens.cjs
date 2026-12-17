const fs = require('fs');

function readTcp(file) {
  try { return fs.readFileSync(file, 'utf8').split('\n').slice(1); } catch (e) { return []; }
}

const want = 8000; // 0x1F40
const hexPort = want.toString(16).toUpperCase().padStart(4, '0');
const inodes = [];
for (const line of readTcp('/proc/net/tcp').concat(readTcp('/proc/net/tcp6'))) {
  const f = line.trim().split(/\s+/);
  if (f.length < 10) continue;
  const local = f[1] || '';
  const state = f[3];
  if (local.endsWith(':' + hexPort) && state === '0A') inodes.push({ local, inode: f[9] });
}

const owners = [];
for (const pid of fs.readdirSync('/proc')) {
  if (!/^\d+$/.test(pid)) continue;
  let fdDir;
  try { fdDir = fs.readdirSync('/proc/' + pid + '/fd'); } catch (e) { continue; }
  for (const fd of fdDir) {
    let link;
    try { link = fs.readlinkSync('/proc/' + pid + '/fd/' + fd); } catch (e) { continue; }
    const m = /^socket:\[(\d+)\]$/.exec(link);
    if (m && inodes.some((i) => i.inode === m[1])) {
      let cmd = '', cwd = '';
      try { cmd = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').replace(/\u0000/g, ' ').trim(); } catch (e) {}
      try { cwd = fs.readlinkSync('/proc/' + pid + '/cwd'); } catch (e) {}
      let start = '';
      try { start = fs.readFileSync('/proc/' + pid + '/stat', 'utf8').split(' ')[21]; } catch (e) {}
      owners.push({ pid, cwd, cmd, starttime: start });
    }
  }
}

console.log(JSON.stringify({ port: want, listenSockets: inodes, owners }, null, 2));
