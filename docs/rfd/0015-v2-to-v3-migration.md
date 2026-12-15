# RFD 15 · Moving installed v2 users to Lectern v3

|           |                                                                                  |
| --------- | -------------------------------------------------------------------------------- |
| **State** | decided                                                                          |
| **Date**  | 2026-12-15                                                                       |
| **Code**  | `.github/workflows/release.yml`, `.github/workflows/update-tap.yml`, `website/`  |

> **In one breath.** Ship `v2.19.0` as the final Tauri v2 release with an in-app notice linking to Lectern 3, mirror `v2.19.0`'s signed `latest.json` onto `v3.0.0`, and point both Homebrew and the website at v3.

## Decision

- **Updater bridge via `v2.19.0`.** `v2` is a Tauri app signed with a minisign updater key (`src-tauri/tauri.conf.json` on the `v2` branch), polling `releases/latest/download/latest.json`. `v3` is an Electron rewrite with no Tauri updater binary inside. Shipping `v2.19.0` with a dismissible notice linking to `https://lectern.stegra05.com/` gives installed v2 users an explicit upgrade path when they open the app.
- **No update loop.** Rewriting `v2.19.0`'s `latest.json` asset URLs to `releases/download/v2.19.0/...` (not `releases/latest/...`) and mirroring that `latest.json` onto the published `v3.0.0` release ensures v2.18.0 and earlier installs update once to `v2.19.0`, while `v2.19.0` compares `2.19.0 == 2.19.0` and stops updating while continuing to show the v3 notice banner.
- **Tap and website move to v3.** `stegra05/homebrew-tap` (`Casks/lectern.rb`) installs `v3.0.0` (`Lectern-macOS.dmg`, signed and notarised with Apple Developer ID, with the old quarantine `caveats` removed), and the website moves to `https://lectern.stegra05.com/` with direct v3 downloads.
- **v2 branch preserved.** The Tauri v2 codebase stays reachable at branch `v2` and tag `v2.19.0`.

## Why

Silent updater failure when `latest.json` disappears would strand existing v2 users indefinitely, while trying to auto-replace a Tauri bundle with an Electron `.app` inside Tauri's zip updater fails signature and bundle verification. A final v2 bridge release plus mirrored `latest.json` costs zero extra updater code in v3 and keeps working for any v2 install opened months later.

## Given up

- Silent in-place upgrade from Tauri v2 to Electron v3 without downloading the `.dmg` or running `brew upgrade --cask stegra05/tap/lectern`.

## Open

- Closed by [#185](https://github.com/stegra05/Lectern/issues/185).
