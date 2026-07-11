import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.{test,spec}.mjs"],
    environment: "node",
    testTimeout: 20000,
  },
});
