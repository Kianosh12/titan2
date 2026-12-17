/* Progressive enhancement for the two auth forms.
   Without JavaScript the forms still work (plain POST to the same endpoints).
   With it, the server's real JSON contract is rendered in place:
     400 validation_error  -> per-field text, aria-invalid, focus moved to the
                              first offending field
     401 invalid_credentials -> one non-enumerating form message
     409 account_exists   -> form message pointing at the sign-in page
     429 rate_limited     -> form message quoting the server's retry window
     5xx / network        -> explicit failure message, never a fake success
   No credential is stored client-side and no secret is embedded here. */
(function () {
  'use strict';

  var MIN_PASSWORD = 8;

  function fieldNodes(form) {
    return Array.prototype.slice.call(form.querySelectorAll('input'));
  }

  function errorNode(form, field) {
    return form.querySelector('[data-error-for="' + field + '"]');
  }

  function setFieldError(form, field, message) {
    var target = errorNode(form, field);
    var input = form.querySelector('[name="' + field + '"]');
    if (target) {
      target.textContent = message || '';
      target.hidden = !message;
    }
    if (input) {
      if (message) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  }

  function clearErrors(form) {
    fieldNodes(form).forEach(function (input) { input.removeAttribute('aria-invalid'); });
    form.querySelectorAll('[data-error-for]').forEach(function (node) {
      node.textContent = '';
      node.hidden = true;
    });
    var formError = form.querySelector('[data-form-error]');
    if (formError) {
      formError.textContent = '';
      formError.hidden = true;
    }
  }

  function showFormError(form, message) {
    var node = form.querySelector('[data-form-error]');
    if (!node) return;
    node.textContent = message;
    node.hidden = false;
  }

  function setBusy(form, busy, label) {
    var button = form.querySelector('[data-submit]');
    if (!button) return;
    if (busy) {
      if (!button.dataset.label) button.dataset.label = button.textContent;
      button.dataset.busyLabel = label;
      button.textContent = label;
      button.setAttribute('aria-busy', 'true');
      button.disabled = true;
    } else {
      if (button.dataset.label) button.textContent = button.dataset.label;
      button.removeAttribute('aria-busy');
      button.disabled = false;
    }
  }

  function focusFirstInvalid(form) {
    var invalid = form.querySelector('[aria-invalid="true"]');
    if (invalid) invalid.focus();
  }

  /* Client checks only shape the request for the server; the server stays
     authoritative and re-validates everything. */
  function localChecks(form, kind, payload) {
    var failed = false;
    if (!payload.email) { setFieldError(form, 'email', 'ایمیل را وارد کنید.'); failed = true; }
    if (!payload.password) { setFieldError(form, 'password', 'رمز عبور را وارد کنید.'); failed = true; }
    else if (kind === 'register' && payload.password.length < MIN_PASSWORD) {
      setFieldError(form, 'password', 'رمز عبور باید حداقل ۸ کاراکتر باشد.'); failed = true;
    }
    if (kind === 'register') {
      var confirm = form.querySelector('[name="passwordConfirm"]');
      if (confirm && confirm.value !== payload.password) {
        setFieldError(form, 'passwordConfirm', 'تکرار رمز عبور با رمز عبور یکسان نیست.');
        failed = true;
      }
    }
    if (failed) focusFirstInvalid(form);
    return !failed;
  }

  function messageFor(status, body) {
    if (status === 409) return 'این ایمیل قبلاً ثبت شده است. می‌توانید وارد شوید.';
    if (status === 401) return body && body.message ? body.message : 'ایمیل یا رمز عبور نادرست است.';
    if (status === 429) {
      var window = body && body.retry_after ? ' لطفاً ' + body.retry_after + ' ثانیه بعد دوباره تلاش کنید.' : ' لطفاً بعداً دوباره تلاش کنید.';
      return 'تعداد تلاش‌ها بیش از حد مجاز است.' + window;
    }
    if (status === 413) return 'حجم درخواست بیش از حد مجاز است.';
    if (status >= 500) return 'خطای سرور رخ داد. لطفاً دوباره تلاش کنید.';
    return 'درخواست پذیرفته نشد. دوباره تلاش کنید.';
  }

  function handleAuthForm(form) {
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      clearErrors(form);

      var kind = form.getAttribute('data-auth-form');
      var data = new FormData(form);
      var payload = { email: data.get('email'), password: data.get('password') };

      if (!localChecks(form, kind, payload)) return;

      var endpoint = kind === 'register' ? '/api/register' : '/api/login';
      setBusy(form, true, 'در حال ارسال…');

      fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload)
      })
        .then(function (response) {
          return response.json().catch(function () { return {}; }).then(function (body) {
            return { status: response.status, body: body };
          });
        })
        .then(function (result) {
          setBusy(form, false);
          if (result.status === 200 || result.status === 201) {
            window.location.assign('/account');
            return;
          }
          if (result.status === 400 && result.body && result.body.fields) {
            Object.keys(result.body.fields).forEach(function (field) {
              setFieldError(form, field, result.body.fields[field]);
            });
            focusFirstInvalid(form);
            return;
          }
          showFormError(form, messageFor(result.status, result.body));
        })
        .catch(function () {
          setBusy(form, false);
          showFormError(form, 'ارتباط با سرور برقرار نشد. اتصال را بررسی کنید و دوباره تلاش کنید.');
        });
    });
  }

  document.querySelectorAll('[data-auth-form]').forEach(handleAuthForm);

  var logoutForm = document.querySelector('[data-logout-form]');
  if (logoutForm) {
    logoutForm.addEventListener('submit', function (event) {
      event.preventDefault();
      fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }).then(function () {
        window.location.assign('/login');
      });
    });
  }
})();
