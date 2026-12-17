const fs = require('fs');
const path = require('path');

const file = path.resolve(__dirname, '..', 'login.html');
const src = fs.readFileSync(file, 'utf8');

const patterns = ['src="http', 'href="http', '@import url(http', '<link rel="stylesheet"'];
const external = patterns.map((p) => ({ pattern: p, count: src.split(p).length - 1 }));

const count = (re) => (src.match(re) || []).length;

const report = {
  path: file,
  bytes: Buffer.byteLength(src),
  hasFormTag: src.includes('<form'),
  externalDependencyRefs: external,
  externalDependencyTotal: external.reduce((n, e) => n + e.count, 0),
  passwordInputs: count(/type="password"/g),
  submitButtons: count(/type="submit"/g),
  scriptTagCount: count(/<script/g),
  styleTagCount: count(/<style/g),
  separateCssOrJsRefs: count(/<script[^>]+src=|<link[^>]+href=/g),
  formCount: count(/<form\b/g),
  labelCount: count(/<label\b/g),
  fetchOrXhrRefs: count(/\bfetch\(|XMLHttpRequest/g),
};

console.log(JSON.stringify(report, null, 2));
