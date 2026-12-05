# RSS Feed for RightPlace

Subscribe to RSS/Atom feeds and read articles inside RightPlace.

Applet id: `@rightplace/rss-feed`.

This repository holds the Applet's source and its history from the RightPlace Core Applets workspace. It holds no release package.

## App icon

The RSS Feed icon is a folded-paper radio puppet. The small transparent PNG uses the RSS symbol for tabs and the sidebar.

| Large | Medium | Tab preview | Sidebar preview |
| --- | --- | --- | --- |
| <img src="icons/rss-feed-512.webp" width="160" height="160" alt="Folded-paper RSS radio on ivory paper"> | <img src="icons/rss-feed-128.webp" width="96" height="96" alt="Folded-paper RSS radio on ivory paper"> | <img src="icons/rss-feed-32.png" width="12" height="12" alt="RSS symbol for the tab"> | <img src="icons/rss-feed-32.png" width="14" height="14" alt="RSS symbol for the sidebar"> |
| [512 × 512 WebP](icons/rss-feed-512.webp) | [128 × 128 WebP](icons/rss-feed-128.webp) | [32 × 32 transparent PNG](icons/rss-feed-32.png) | [32 × 32 transparent PNG](icons/rss-feed-32.png) |

## Building

This repository builds the Applet on its own: `pnpm install`, then `pnpm build` (the page, the Rust methods module) or
`pnpm dev` (a development session in a running RightPlace). The shared code it uses is copied under `shared/`.

It still needs the RightPlace packages it links to (`@rightplace/applet-build`, `@rightplace/applet-host-compat`,
`@rightplace/applet-sdk`, `@rightplace/ui`, and the Rust crate `rp-applet-guest`), resolved from a `rightplace-project`
checkout beside this repository's parent folder. Those packages are not published yet.

## License

Apache License 2.0. See [LICENSE](LICENSE).
