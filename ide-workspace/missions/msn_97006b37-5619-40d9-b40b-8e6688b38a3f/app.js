(function () {
  "use strict";

  var form = document.getElementById("contact-form");
  var formStatus = document.getElementById("form-status");
  var successMessage = document.getElementById("success-message");

  var fields = [
    {
      input: document.getElementById("full-name"),
      error: document.getElementById("full-name-error"),
      label: "نام و نام خانوادگی",
      validate: function (value) {
        if (!value) return "لطفاً «نام و نام خانوادگی» را وارد کنید.";
        if (value.length < 3) return "«نام و نام خانوادگی» باید حداقل ۳ نویسه باشد.";
        return null;
      }
    },
    {
      input: document.getElementById("email"),
      error: document.getElementById("email-error"),
      label: "ایمیل",
      validate: function (value) {
        if (!value) return "لطفاً «ایمیل» را وارد کنید.";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
          return "«ایمیل» معتبر نیست؛ نمونهٔ درست: name@example.com";
        }
        return null;
      }
    },
    {
      input: document.getElementById("message"),
      error: document.getElementById("message-error"),
      label: "پیام",
      validate: function (value) {
        if (!value) return "لطفاً «پیام» را وارد کنید.";
        if (value.length < 10) return "«پیام» باید حداقل ۱۰ نویسه باشد.";
        return null;
      }
    }
  ];

  function setFieldState(field, message) {
    if (message) {
      field.error.textContent = message;
      field.error.hidden = false;
      field.input.setAttribute("aria-invalid", "true");
    } else {
      field.error.textContent = "";
      field.error.hidden = true;
      field.input.removeAttribute("aria-invalid");
    }
  }

  function clearSuccess() {
    successMessage.textContent = "";
    successMessage.hidden = true;
  }

  function clearFormStatus() {
    formStatus.textContent = "";
    formStatus.hidden = true;
  }

  function validateAll() {
    var invalidCount = 0;
    var firstInvalid = null;

    fields.forEach(function (field) {
      var value = field.input.value.trim();
      var message = field.validate(value);
      setFieldState(field, message);
      if (message) {
        invalidCount += 1;
        if (!firstInvalid) firstInvalid = field;
      }
    });

    return { invalidCount: invalidCount, firstInvalid: firstInvalid };
  }

  fields.forEach(function (field) {
    field.input.addEventListener("input", function () {
      if (field.input.getAttribute("aria-invalid") === "true") {
        setFieldState(field, field.validate(field.input.value.trim()));
      }
      clearFormStatus();
    });
  });

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    clearSuccess();

    var result = validateAll();

    if (result.invalidCount > 0) {
      formStatus.textContent =
        "فرم ارسال نشد: " + result.invalidCount + " فیلد نیاز به اصلاح دارد. " +
        "پیام خطای هر فیلد در زیر آن نمایش داده می‌شود.";
      formStatus.hidden = false;
      if (result.firstInvalid) result.firstInvalid.input.focus();
      return;
    }

    clearFormStatus();
    successMessage.textContent =
      "اطلاعات شما در این صفحه پذیرفته شد، اما به هیچ سروری ارسال نشد و " +
      "هیچ‌جا ذخیره نشد — این فرم فقط سمت کاربر (client-side) است.";
    fields.forEach(function (field) {
      field.input.value = "";
      setFieldState(field, null);
    });
    successMessage.hidden = false;
  });

  form.addEventListener("reset", function () {
    clearFormStatus();
    clearSuccess();
    fields.forEach(function (field) {
      setFieldState(field, null);
    });
  });
})();
