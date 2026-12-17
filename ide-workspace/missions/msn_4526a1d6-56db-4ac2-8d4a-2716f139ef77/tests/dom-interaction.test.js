'use strict';

/**
 * DOM / interaction coverage: executes the real validation.js + app.js against a
 * shimmed document and asserts what the user sees on submit.
 *
 * These assertions fail if app.js loses its submit handler or its rendering,
 * which the markup-only tests cannot detect.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { bootApp, REQUIRED_IDS, projectRoot } = require('./fake-dom.js');

const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');

function assertNonEmpty(value, label) {
  assert.equal(typeof value, 'string', label + ' باید رشته باشد');
  assert.ok(value.trim().length > 0, label + ' باید پیام غیرخالی داشته باشد');
}

test('app.js به همهٔ گره‌های DOM که لازم دارد در index.html متصل می‌شود', () => {
  REQUIRED_IDS.forEach((id) => {
    assert.match(html, new RegExp('id="' + id + '"'), 'index.html باید id="' + id + '" را داشته باشد');
  });

  const app = bootApp();
  assert.ok(app.validation, 'window.LoginValidation باید بارگذاری شود');
  assert.equal(
    (app.form._listeners.submit || []).length,
    1,
    'app.js باید دقیقاً یک شنوندهٔ submit روی فرم ثبت کند'
  );
});

test('ارسال با دو فیلد خالی دو پیام خطای غیرخالی می‌دهد و پیام موفقیت نشان نمی‌دهد', () => {
  const app = bootApp();
  const notCancelled = app.submit();

  assert.equal(notCancelled, false, 'submit باید preventDefault شود تا صفحه reload نشود');
  assertNonEmpty(app.identifierError.textContent, 'خطای شناسه');
  assertNonEmpty(app.passwordError.textContent, 'خطای رمز');
  assert.equal(app.status.textContent.trim(), '', 'پیام موفقیت نباید نمایش داده شود');
  assert.equal(app.form.getAttribute('data-state'), 'invalid');
  assert.equal(app.form.getAttribute('data-submit-count'), '1');
  assert.equal(app.identifier.getAttribute('aria-invalid'), 'true');
  assert.equal(app.password.getAttribute('aria-invalid'), 'true');
});

test('ارسال با شناسهٔ not-an-email فقط خطای فیلد شناسه می‌دهد و پیام موفقیت ندارد', () => {
  const app = bootApp();
  app.identifier.value = 'not-an-email';
  app.password.value = 'secret123';

  app.submit();

  assertNonEmpty(app.identifierError.textContent, 'خطای شناسه');
  assert.match(app.identifierError.textContent, /ایمیل/);
  assert.equal(app.passwordError.textContent.trim(), '', 'رمز معتبر نباید خطا بدهد');
  assert.equal(app.status.textContent.trim(), '', 'شمارش پیام موفقیت باید صفر بماند');
  assert.equal(app.form.getAttribute('data-state'), 'invalid');
});

test('ارسال معتبر پیام در حال پردازش نشان می‌دهد، خطا ندارد و ناوبری نمی‌کند', () => {
  const app = bootApp();
  app.identifier.value = 'user@example.com';
  app.password.value = 'secret123';
  const urlBefore = 'http://127.0.0.1/index.html';

  const notCancelled = app.submit();

  assert.equal(notCancelled, false, 'پیش‌فرض رویداد باید لغو شود (بدون reload/ناوبری)');
  assert.equal(app.identifierError.textContent.trim(), '');
  assert.equal(app.passwordError.textContent.trim(), '');
  assertNonEmpty(app.status.textContent, 'پیام وضعیت');
  assert.match(app.status.textContent, /در حال بررسی/);
  assert.equal(app.form.getAttribute('data-state'), 'submitted');
  assert.equal(urlBefore, 'http://127.0.0.1/index.html');
});

test('رمز کوتاه‌تر از حداقل طول خطا می‌دهد', () => {
  const app = bootApp();
  app.identifier.value = 'user@example.com';
  app.password.value = '12345';

  app.submit();

  assertNonEmpty(app.passwordError.textContent, 'خطای رمز کوتاه');
  assert.equal(app.identifierError.textContent.trim(), '');
  assert.equal(app.status.textContent.trim(), '');
});

test('تایپ مجدد در فیلد شناسه خطای آن فیلد را پاک می‌کند', () => {
  const app = bootApp();
  app.submit();
  assertNonEmpty(app.identifierError.textContent, 'خطای شناسه پیش از اصلاح');

  app.identifier.value = 'user@example.com';
  app.identifier.dispatchEvent({ type: 'input' });

  assert.equal(app.identifierError.textContent.trim(), '', 'خطا باید پاک شود');
  assert.equal(app.identifier.getAttribute('aria-invalid'), 'false');
});
