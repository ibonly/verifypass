import { afterEach, beforeEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";

// React reports real defects through console.error (duplicate keys, invalid
// nesting, state updates on unmounted trees). Any such message fails the test,
// unless the test opted out with expectConsoleErrors().
let errors = [];
globalThis.__expectConsoleErrors = false;

beforeEach(() => {
  errors = [];
  globalThis.__expectConsoleErrors = false;
  vi.spyOn(console, "error").mockImplementation((...args) => { errors.push(args.map(String).join(" ")); });
  window.alert = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  const seen = errors, expected = globalThis.__expectConsoleErrors;
  errors = [];
  if (seen.length && !expected) throw new Error(`console.error during the test: ${seen[0].slice(0, 400)}`);
});
