import { defineConfig } from "vitest/config";

// The SDK is linked from the sibling rightplace-project; one copy of React and jotai for both,
// as the kit build bundles one into the page.
export default defineConfig({
  resolve: { dedupe: ["react", "react-dom", "jotai"] },
  test: { include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"] },
});
