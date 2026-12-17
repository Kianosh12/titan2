'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const validation = require('../validation.js');

const projectRoot = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');

test('قالب ایمیل خالی خطا می‌دهد', () => {
  assert.equal(typeof validation.validateIdentifier(''), 'string');
  assert.ok(validation.validateIdentifier('').length > 0);
  assert.ok(validation.validateIdentifier('   ').length > 0);
});

test('ایمیل با قالب نامعتبر خطا می‌دهد', () => {
  assert.ok(validation.validateIdentifier('not-an-email').length > 0);
  assert.ok(validation.validateIdentifier('user@').length > 0);
  assert.ok(validation.validateIdentifier('user@example').length > 0);
});

test('ایمیل معتبر بدون خطا پذیرفته می‌شود', () => {
  assert.equal(validation.validateIdentifier('user@example.com'), '');
  assert.equal(validation.validateIdentifier('  user@example.com  '), '');
});

test('رمز خالی و کوتاه خطا می‌دهد و رمز معتبر بدون خطاست', () => {
  assert.ok(validation.validatePassword('').length > 0);
  assert.ok(validation.validatePassword('123').length > 0);
  assert.equal(validation.validatePassword('secret123'), '');
});

test('validate هر دو خطا را همزمان برمی‌گرداند و valid را درست تنظیم می‌کند', () => {
  const bothEmpty = validation.validate({ identifier: '', password: '' });
  assert.equal(bothEmpty.valid, false);
  assert.ok(bothEmpty.identifier.length > 0);
  assert.ok(bothEmpty.password.length > 0);

  const badEmail = validation.validate({ identifier: 'not-an-email', password: 'secret123' });
  assert.equal(badEmail.valid, false);
  assert.ok(badEmail.identifier.length > 0);
  assert.equal(badEmail.password, '');

  const ok = validation.validate({ identifier: 'user@example.com', password: 'secret123' });
  assert.equal(ok.valid, true);
  assert.equal(ok.identifier, '');
  assert.equal(ok.password, '');
});

test('صفحهٔ HTML دقیقاً یک فرم و فیلدهای لازم را دارد', () => {
  const formTags = html.match(/<form\b/gi) || [];
  assert.equal(formTags.length, 1);
  assert.equal((html.match(/type="email"/g) || []).length, 1);
  assert.equal((html.match(/type="password"/g) || []).length, 1);
  assert.equal((html.match(/type="submit"/g) || []).length, 1);
});

test('صفحهٔ HTML راست‌به‌چپ فارسی و برچسب‌دار است', () => {
  assert.match(html, /<html[^>]*lang="fa"/);
  assert.match(html, /<html[^>]*dir="rtl"/);
  assert.match(html, /<label for="identifier">[^<]+<\/label>/);
  assert.match(html, /<label for="password">[^<]+<\/label>/);
  assert.equal((html.match(/<label\b/gi) || []).length, 2);
  assert.match(html, /src="app\.js"/);
  assert.match(html, /src="validation\.js"/);
});

test('فایل‌های منبع وجود دارند و کلید محرمانه یا منبع خارجی ندارند', () => {
  ['styles.css', 'app.js', 'validation.js'].forEach((name) => {
    assert.ok(fs.existsSync(path.join(projectRoot, name)), name + ' موجود نیست');
  });
  const sources = ['index.html', 'styles.css', 'app.js', 'validation.js']
    .map((name) => fs.readFileSync(path.join(projectRoot, name), 'utf8'))
    .join('\n');
  assert.doesNotMatch(sources, /api[_-]?key\s*[:=]/i);
  assert.doesNotMatch(sources, /https?:\/\/(?!localhost|127\.0\.0\.1)/i);
});
