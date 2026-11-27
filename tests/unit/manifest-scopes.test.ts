// Guard against shipping a bundle whose `applet.json` declares a scope that
// the host's KNOWN_SCOPES whitelist (and therefore the install pipeline)
// won't accept. Catches the SP3 dev failures (UnknownScope { "rss:read" },
// invented "sdk:fs", etc.) at `pnpm test` time, before any release build.
//
// Source of truth: `apps/rightplace-applet-build/catalog.json`, regenerated
// from permissions/mod.rs + resource_sdk/manifest.rs by
// `node dist/catalog/cli.js`.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APPLET_JSON = path.resolve(HERE, "../../applet.json");
const CATALOG_JSON = path.resolve(
  // The permission catalog lives in the rightplace-project checkout:
  // RP_CORE_REPO, or the sibling folder of this repository.
  process.env.RP_CORE_REPO ?? path.resolve(HERE, "../../../../../rightplace-project"),
  "apps/rightplace-applet-build/catalog.json",
);

interface Catalog {
  scopes: { name: string }[];
}

describe("rss-feed applet.json scope manifest", () => {
  it("declares only scopes that exist in the host permissions catalog", () => {
    const applet = JSON.parse(readFileSync(APPLET_JSON, "utf8")) as {
      scopes: string[];
    };
    const catalog = JSON.parse(readFileSync(CATALOG_JSON, "utf8")) as Catalog;
    const known = new Set(catalog.scopes.map((s) => s.name));

    const unknown = applet.scopes.filter((s) => !known.has(s));
    expect(unknown, `Unknown scope(s) in applet.json: ${unknown.join(", ")}`).toEqual([]);
  });
});
