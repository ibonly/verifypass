import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ command }) => ({
  plugins: [react()],
  define: {
    __VP_API_BASE__: JSON.stringify(
      process.env.VP_API_BASE || (command === "serve" ? "http://localhost:3000" : "https://api.verifypass.com")
    )
  },
  // Component tests (Vitest). The plain *.test.js files run under `node --test` and are not picked up here.
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.jsx"],
    setupFiles: ["tests/setup.js"],
    restoreMocks: true
  }
}));
