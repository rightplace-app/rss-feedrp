# RSS Feed for RightPlace

Subscribe to RSS/Atom feeds and read articles inside RightPlace.

Applet id: `@rightplace/rss-feed`.

This repository holds the Applet's source and its history from the RightPlace Core Applets workspace.

## App icon

The RSS Feed icon is a folded-paper radio puppet. The small transparent PNG uses the RSS symbol for tabs and the sidebar.

| Large | Medium | Tab preview | Sidebar preview |
| --- | --- | --- | --- |
| <img src="icons/rss-feed-512.webp" width="160" height="160" alt="Folded-paper RSS radio on ivory paper"> | <img src="icons/rss-feed-128.webp" width="96" height="96" alt="Folded-paper RSS radio on ivory paper"> | <img src="icons/rss-feed-32.png" width="12" height="12" alt="RSS symbol for the tab"> | <img src="icons/rss-feed-32.png" width="14" height="14" alt="RSS symbol for the sidebar"> |
| [512 × 512 WebP](icons/rss-feed-512.webp) | [128 × 128 WebP](icons/rss-feed-128.webp) | [32 × 32 transparent PNG](icons/rss-feed-32.png) | [32 × 32 transparent PNG](icons/rss-feed-32.png) |

## Building

This folder uses RightPlace's in-app layout (`page/`, `backend/`): add it in the app and develop or build it there.
`pnpm test` and `pnpm typecheck` check it outside the app. The page's one third-party package is copied under
`page/vendor/` (see `page/vendor/vendor.json`).

The backend names the Rust crate `rp-applet-guest`, resolved from a `rightplace-project` checkout beside this
repository's parent folder (`.cargo/config.toml`). It is not published yet.

## License

Apache License 2.0. See [LICENSE](LICENSE).
