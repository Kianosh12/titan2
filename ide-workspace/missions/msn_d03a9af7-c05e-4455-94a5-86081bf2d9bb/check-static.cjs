const fs = require('fs');
const src = fs.readFileSync('login.html', 'utf8');
const pats = ['src="http', 'href="http', '@import url(http', '<link rel="stylesheet"'];
const c = (re) => (src.match(re) || []).length;
console.log(JSON.stringify({
  bytes: Buffer.byteLength(src),
  hasFormTag: src.includes('<form'),
  formCount: c(/<form\b/g),
  passwordInputs: c(/type="password"/g),
  submitButtons: c(/type="submit"/g),
  labelCount: c(/<label\b/g),
  externalDependencyRefs: pats.map((p) => ({ pattern: p, count: src.split(p).length - 1 })),
  externalDependencyTotal: pats.reduce((n, p) => n + src.split(p).length - 1, 0),
  separateCssOrJsRefs: c(/<script[^>]+src=|<link[^>]+href=/g),
  fetchOrXhrRefs: c(/\bfetch\(|XMLHttpRequest/g),
}, null, 2));
