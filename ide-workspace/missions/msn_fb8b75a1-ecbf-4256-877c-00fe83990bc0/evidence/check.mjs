import fs from 'node:fs';

const t = fs.readFileSync('login.html', 'utf8');
const violations = [];
if (/<script[^>]*\ssrc=/i.test(t)) violations.push('script_src');
if (/<link[^>]*stylesheet/i.test(t)) violations.push('link_stylesheet');
if (/@import/i.test(t)) violations.push('at_import');
if (/url\(\s*['"]?https?:/i.test(t)) violations.push('url_http');

const out = {
  bytes: t.length,
  violations,
  inlineStyleBlock: /<style>/i.test(t),
  inlineScriptBlock: /<script>/i.test(t),
  novalidate: /novalidate/i.test(t),
  htmlDirRtl: /<html[^>]*dir="rtl"/i.test(t),
  htmlLangFa: /<html[^>]*lang="fa"/i.test(t),
  viewportMeta: /name="viewport"[^>]*width=device-width/i.test(t),
  emailInputs: (t.match(/type="email"/g) || []).length,
  passwordInputs: (t.match(/type="password"/g) || []).length,
  labelForEmail: /<label for="email"/i.test(t),
  labelForPassword: /<label for="password"/i.test(t),
  persianStrings: (t.match(/[\u0600-\u06FF]/g) || []).length,
  usesTextContentForErrors: /\.textContent\s*=/.test(t),
  noInnerHtml: !/innerHTML/i.test(t),
  noConsoleLog: !/console\.(log|debug|info)/.test(t),
  noStorageWrites: !/(localStorage|sessionStorage)\.setItem/.test(t)
};

const ok =
  violations.length === 0 && out.inlineStyleBlock && out.inlineScriptBlock &&
  out.novalidate && out.htmlDirRtl && out.htmlLangFa && out.viewportMeta &&
  out.emailInputs === 1 && out.passwordInputs === 1 && out.labelForEmail &&
  out.labelForPassword && out.usesTextContentForErrors && out.noInnerHtml &&
  out.noConsoleLog && out.noStorageWrites;

console.log(JSON.stringify(out, null, 2));
console.log(ok ? 'RESULT=PASS' : 'RESULT=FAIL');
process.exit(ok ? 0 : 1);
