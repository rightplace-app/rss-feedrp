# RSS Feed

Subscribe to RSS/Atom feeds and read articles inside RightPlace.

Applet id: `@rightplace/rss-feed`.

This repository holds the Applet's source and its history from the RightPlace Core Applets workspace. It holds no release package.

## Not in this repository yet

This source does not build from this repository alone. It imports, or is built with, the following, which are not included here.

Workspace packages:

- `@rightplace/applet-build`
- `@rightplace/applet-host-compat`
- `@rightplace/applet-sdk`
- `@rightplace/ui`
- `rp-applet-guest` (Rust crate, the guest SDK of the Applet's methods)

Shared folders of the workspace (`shared/`):

- none

Build setup:

- the workspace `package.json` and lockfile (third-party dependency versions) and `tsconfig.json` (path aliases)
- the Vite build configuration at the workspace root: `vite.config.rss-feed.ts`
- the Rust methods build script (`shared-native/build-rust-methods.mjs`) and the workspace `.cargo/config.toml`, which locates the guest crate
- `applets/email/`: the build configuration maps some test aliases into that Applet's source

## License

Apache License 2.0. See [LICENSE](LICENSE).
