(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.LoginValidation = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  var MIN_PASSWORD_LENGTH = 6;
  var MIN_PASSWORD_LENGTH_FA = '۶';

  function validateIdentifier(value) {
    var text = typeof value === 'string' ? value.trim() : '';
    if (text === '') {
      return 'ایمیل را وارد کنید.';
    }
    if (!EMAIL_PATTERN.test(text)) {
      return 'ایمیل واردشده معتبر نیست؛ نمونه: you@example.com';
    }
    return '';
  }

  function validatePassword(value) {
    var text = typeof value === 'string' ? value : '';
    if (text === '') {
      return 'رمز عبور را وارد کنید.';
    }
    if (text.length < MIN_PASSWORD_LENGTH) {
      return 'رمز عبور باید حداقل ' + MIN_PASSWORD_LENGTH_FA + ' کاراکتر باشد.';
    }
    return '';
  }

  function validate(values) {
    var input = values || {};
    var identifier = validateIdentifier(input.identifier);
    var password = validatePassword(input.password);
    return {
      identifier: identifier,
      password: password,
      valid: identifier === '' && password === ''
    };
  }

  return {
    MIN_PASSWORD_LENGTH: MIN_PASSWORD_LENGTH,
    validateIdentifier: validateIdentifier,
    validatePassword: validatePassword,
    validate: validate
  };
});
