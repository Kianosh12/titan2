/**
 * Re-export of the browser-safe Agent Max surface for the UI. Vite only
 * follows this module, so node-only adapters (SQLite) never enter the
 * browser bundle.
 */

export * from '../../../../agent-max/browser.js';
