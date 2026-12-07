import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// The interface's own tests: pure logic, the i18n texts, the commands' names against the Rust side, and the
// main new views rendered in a simulated browser with the Rust side mocked.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/test/setup.ts"],
  },
});
