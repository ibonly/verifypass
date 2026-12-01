import js from "@eslint/js";
import globals from "globals";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";

export default [
  { ignores: ["dist/**"] },
  js.configs.recommended,
  {
    files: ["src/**/*.{js,jsx}", "tests/**/*.{js,jsx}"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
      // __VP_API_BASE__ is injected by Vite at build time
      globals: { ...globals.browser, __VP_API_BASE__: "readonly" }
    },
    plugins: { react, "react-hooks": reactHooks },
    settings: { react: { version: "18.3" } },
    rules: {
      // Rules of hooks and the React compiler's purity checks (refs, set-state-in-effect, static components, ...)
      ...reactHooks.configs.recommended.rules,
      "react-hooks/exhaustive-deps": "error",
      // only so that a component used in JSX counts as a used variable
      "react/jsx-uses-vars": "error",
      "react/jsx-key": "error",
      "react/no-array-index-key": "error",
      "react/no-unstable-nested-components": "error"
    }
  },
  {
    files: ["tests/**/*.{js,jsx}", "*.config.js"],
    languageOptions: { globals: { ...globals.node } }
  }
];
