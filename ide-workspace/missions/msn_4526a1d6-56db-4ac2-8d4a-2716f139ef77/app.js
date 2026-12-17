(function () {
  'use strict';

  var form = document.getElementById('login-form');
  var validation = window.LoginValidation;
  if (!form || !validation) {
    return;
  }

  var identifierInput = document.getElementById('identifier');
  var passwordInput = document.getElementById('password');
  var identifierError = document.getElementById('identifier-error');
  var passwordError = document.getElementById('password-error');
  var statusMessage = document.getElementById('form-status');
  var submitCount = 0;

  function renderError(element, message) {
    element.textContent = message || '';
  }

  function clearStatus() {
    statusMessage.textContent = '';
    statusMessage.setAttribute('data-kind', 'none');
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();

    submitCount += 1;
    form.setAttribute('data-submit-count', String(submitCount));

    var result = validation.validate({
      identifier: identifierInput.value,
      password: passwordInput.value
    });

    renderError(identifierError, result.identifier);
    renderError(passwordError, result.password);
    identifierInput.setAttribute('aria-invalid', result.identifier ? 'true' : 'false');
    passwordInput.setAttribute('aria-invalid', result.password ? 'true' : 'false');

    if (!result.valid) {
      form.setAttribute('data-state', 'invalid');
      clearStatus();
      if (result.identifier) {
        identifierInput.focus();
      } else {
        passwordInput.focus();
      }
      return;
    }

    form.setAttribute('data-state', 'submitted');
    statusMessage.setAttribute('data-kind', 'success');
    statusMessage.textContent = 'اطلاعات ورود دریافت شد؛ در حال بررسی اعتبارنامه...';
  });

  identifierInput.addEventListener('input', function () {
    if (identifierError.textContent !== '') {
      renderError(identifierError, '');
      identifierInput.setAttribute('aria-invalid', 'false');
    }
  });

  passwordInput.addEventListener('input', function () {
    if (passwordError.textContent !== '') {
      renderError(passwordError, '');
      passwordInput.setAttribute('aria-invalid', 'false');
    }
  });
})();
