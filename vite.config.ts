import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { rightplaceAppletPreset } from "@rightplace/applet-build/vite-preset";

// `@shared/*` → bundle `shared/` dir. Per-applet build configs each declare
// this alias; declaring it here too lets vitest (which uses this root config)
// resolve `@shared/...` imports from applet source under test.
const sharedDir = fileURLToPath(new URL("./shared", import.meta.url));
// Host adapters shared with the In-house repository (repo-split design 4.3).
const hostCompatDir = fileURLToPath(new URL("./node_modules/@rightplace/applet-host-compat/src", import.meta.url));
const emailSrc = fileURLToPath(new URL("./shared/email-compat", import.meta.url));
const emailCompat = emailSrc;

// Multi-applet bundle layout: per-applet sources live under `applets/<id>/`,
// per-applet build output lives under `applets/<id>/dist/`. Output path must
// match the URL the host's `bundleLoader` constructs, which is
// `{bundleId}/{version}/{appletPath}/{appletEntry}` (see
// `apps/rightplace-core/src/lib/bundleLoader.ts:buildAppletUrl` and the
// `rpresource://` scheme handler in `src-tauri/src/lib.rs`).
const preset = rightplaceAppletPreset({
  entry: "src/index.ts",
  // `@tauri-apps/api/*` is intentionally NOT externalized: the host
  // importmap only carries the `@rp/external/*` shims (react, react-dom,
  // ui) and adding a Tauri entry there would couple every bundle to a
  // moving Tauri API surface. The bundle (and the inlined SDK) just
  // imports `@tauri-apps/api/core`; rollup pulls the implementation in,
  // and at runtime Tauri's `invoke` calls `window.__TAURI_INTERNALS__`,
  // which is the same global already injected for the host. No
  // duplication concern (the SDK only inlines a thin invoke wrapper).
});
export default defineConfig(({ mode }) => ({
  ...preset,
  define: {
    ...preset.define,
    // The applet preset deliberately builds production bundles. Vitest needs
    // React's test helpers, which are only exported outside production mode.
    "process.env.NODE_ENV": JSON.stringify(mode === "test" ? "test" : "production"),
  },
  resolve: {
    ...preset.resolve,
    alias: {
      ...((preset.resolve?.alias as Record<string, string> | undefined) ?? {}),
      "@rightplace/applet-host-compat": hostCompatDir,
      "@shared": sharedDir,
      // Exact aliases let Vitest mount the email widget with the same host
      // compatibility modules used by its dedicated browser build.
      "@/components/CachedAvatar": `${sharedDir}/email/CachedAvatar`,
      "@/components/layout/WidgetSectionLayout": `${emailCompat}/WidgetSectionLayout`,
      "@/hooks/useResizableSections": `${emailCompat}/useResizableSections`,
      "@/lib/emailUtils": `${sharedDir}/email/emailUtils`,
      "@/stores/emailAtoms": `${sharedDir}/email/emailAtoms`,
      "@/stores/emailStore": `${sharedDir}/email/emailStore`,
    },
  },
  build: {
    ...preset.build,
    outDir: "dist",
    emptyOutDir: true,
  },
}));
