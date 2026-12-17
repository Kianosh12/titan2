'use strict';

/**
 * Minimal, dependency-free DOM shim used to execute the real app.js +
 * validation.js sources against a document, so the automated suite covers
 * submit handling, error rendering and success feedback (not just markup).
 *
 * Only the surface app.js actually uses is implemented:
 *   document.getElementById, element.value / textContent / className,
 *   setAttribute / getAttribute, focus, addEventListener, dispatchEvent.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.join(__dirname, '..');

function createElement(id, tagName) {
  return {
    id: id,
    tagName: tagName || 'DIV',
    textContent: '',
    value: '',
    focused: false,
    _attributes: Object.create(null),
    _listeners: Object.create(null),
    setAttribute(name, value) {
      this._attributes[name] = String(value);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this._attributes, name)
        ? this._attributes[name]
        : null;
    },
    removeAttribute(name) {
      delete this._attributes[name];
    },
    focus() {
      this.focused = true;
      if (this._document) {
        this._document.activeElement = this;
      }
    },
    addEventListener(type, handler) {
      if (!this._listeners[type]) {
        this._listeners[type] = [];
      }
      this._listeners[type].push(handler);
    },
    dispatchEvent(event) {
      const normalized = Object.assign(
        {
          type: '',
          defaultPrevented: false,
          preventDefault: function () {
            this.defaultPrevented = true;
          }
        },
        event
      );
      const handlers = this._listeners[normalized.type] || [];
      handlers.forEach(function (handler) {
        handler(normalized);
      });
      return !normalized.defaultPrevented;
    }
  };
}

/** Ids app.js requires; a missing one makes app.js bail out silently. */
const REQUIRED_IDS = [
  'login-form',
  'identifier',
  'password',
  'identifier-error',
  'password-error',
  'form-status'
];

/**
 * Boots validation.js + app.js inside a fresh VM context bound to a shimmed
 * document. Returns the shimmed elements plus a helper to fire events.
 */
function bootApp() {
  const elements = Object.create(null);
  REQUIRED_IDS.forEach(function (id) {
    const tagName = id === 'login-form' ? 'FORM' : id.indexOf('-error') > -1 ? 'P' : id === 'form-status' ? 'P' : 'INPUT';
    elements[id] = createElement(id, tagName);
  });

  const document = {
    activeElement: null,
    getElementById(id) {
      return Object.prototype.hasOwnProperty.call(elements, id) ? elements[id] : null;
    },
    _elements: elements
  };

  Object.keys(elements).forEach(function (id) {
    elements[id]._document = document;
  });

  const context = { document: document, console: console };
  context.window = context;
  vm.createContext(context);

  ['validation.js', 'app.js'].forEach(function (name) {
    const source = fs.readFileSync(path.join(projectRoot, name), 'utf8');
    vm.runInContext(source, context, { filename: name });
  });

  return {
    document: document,
    form: elements['login-form'],
    identifier: elements.identifier,
    password: elements.password,
    identifierError: elements['identifier-error'],
    passwordError: elements['password-error'],
    status: elements['form-status'],
    validation: context.LoginValidation,
    submit() {
      return this.form.dispatchEvent({ type: 'submit', bubbles: true, cancelable: true });
    }
  };
}

module.exports = { bootApp, createElement, REQUIRED_IDS, projectRoot };
