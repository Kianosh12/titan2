import fs from 'node:fs';

const files = { html: 'index.html', readme: 'README.md', probe: 'responsive-probe.html' };
const text = {};
for (const [key, name] of Object.entries(files)) text[key] = fs.readFileSync(name, 'utf8');

const html = text.html;
const readme = text.readme;

const checks = {
  form_element: html.includes('<form'),
  email_field: html.includes('type="email"'),
  password_field: html.includes('type="password"'),
  submit_button: html.includes('type="submit"'),
  submit_label_persian: html.includes('ورود'),
  rtl_fa: html.includes('dir="rtl"') && html.includes('lang="fa"'),
  prevents_navigation: html.includes('preventDefault'),
  readme_mentions_index: readme.includes('index.html'),
  readme_server_cmd: readme.includes('http.server')
};

// Real credential assignment: key = "non empty literal"
const credential = /(api[_-]?key|client_secret|access_token|bearer)\s*[:=]\s*["'][^"']{6,}["']/gi;
const findings = [];
for (const [key, name] of Object.entries(files)) {
  const body = text[key];
  let m;
  while ((m = credential.exec(body)) !== null) {
    findings.push(name + '@' + m.index + ':' + m[1]);
  }
}
checks.no_hardcoded_secrets = findings.length === 0;

let failed = 0;
for (const [name, ok] of Object.entries(checks)) {
  if (!ok) failed += 1;
  console.log((ok ? 'PASS ' : 'FAIL ') + name);
}
console.log('credential_findings ' + findings.length + ' ' + JSON.stringify(findings));
console.log('index_html_bytes ' + html.length);
process.exit(failed === 0 ? 0 : 1);
