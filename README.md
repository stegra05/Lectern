<div align="center">

<img src="website/assets/lectern-light.svg" alt="Lectern app icon" width="68" />

# Lectern

**Turn a semester of lecture slides and past exams into an Anki deck you trust.**

[![Website](https://img.shields.io/badge/website-lectern.stegra05.com-0064D2)](https://lectern.stegra05.com/)
[![Release](https://img.shields.io/github/v/release/stegra05/Lectern)](https://github.com/stegra05/Lectern/releases)
[![CI](https://github.com/stegra05/Lectern/actions/workflows/ci.yml/badge.svg)](https://github.com/stegra05/Lectern/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-1A7F37.svg)](LICENSE)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-636366)

[Website](https://lectern.stegra05.com/) ·
[Download](https://lectern.stegra05.com/#download) ·
[Releases](https://github.com/stegra05/Lectern/releases) ·
[Support](https://lectern.stegra05.com/support/)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="website/assets/shots/09-formula-card-dark.webp" />
  <img src="website/assets/shots/09-formula-card-light.webp" alt="Lectern v3 lecture ring map and side panel showing formula and cited cards ready to send to Anki." width="880" />
</picture>

</div>

<br />

Drop a course folder of lecture PDFs and past exams, pick your target grade (`pass`, `good grade`, or `top grade`), and let Lectern build atomic, slide-cited flashcards straight into Anki. The method lives in TypeScript tooling and fixed card templates while cheap OpenAI models only fill structured slots, running completely locally with your own API key.

## Why Lectern

- **Prioritized by past exams.** On four unseen Entrepreneurship papers, guiding builds with past exams raised recallable exam marks from 31.3% (single slides-only build) to a 48.6% mean across three exam-guided builds ([`docs/status.md`](docs/status.md)).
- **Built for real courses, end to end.** On a full 10-lecture course (337 slides + 8 past papers) sent through the desktop app into Anki, Lectern generated 361 cards in 262.3 seconds for $0.287. Adding the 11th lecture (19 slides) later built only its 25 new cards in 45.7 seconds for $0.020 while leaving all 361 earlier Anki notes untouched.
- **Every card cites its slide.** Each card carries an expandable `<details>` plate with a high-resolution PNG of the source slide and excerpt, verified in real Anki Desktop (Qt WebEngine light and night modes).
- **Upfront estimate and 3x hard cap.** Before making the first model call, Lectern shows the expected cost and refuses to start any call that would push a build past three times that estimate. Each finished lecture is saved immediately to disk so interrupted runs never double-bill completed lectures.
- **Native templates that match the question shape.** Symmetric contrast cards, numbered proof chains, closings/clozes, formulas (KaTeX in app, MathJax in Anki), and code blocks keep the same geometry on both front and back (`Lectern Q&A` and `Lectern Cloze v3`).
- **Local-first and private.** Courses are plain YAML/JSON folders on your drive, your OpenAI API key stays encrypted in your OS credential store, and cards sync locally over AnkiConnect (`127.0.0.1:8765`).

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="website/assets/shots/04-files-and-goal-dark.webp" />
  <img src="website/assets/shots/04-files-and-goal-light.webp" alt="Course setup sorting lectures and past exams automatically alongside the goal picker." width="840" />
</picture>

<br /><br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="website/assets/shots/02-courses-lengths-1100x720-dark.webp" />
  <img src="website/assets/shots/02-courses-lengths-1100x720-light.webp" alt="Courses overview showing colour-coded winding lecture tracks across courses of varying lengths." width="840" />
</picture>

</div>

## Install

Download from **[lectern.stegra05.com](https://lectern.stegra05.com/#download)** or directly from GitHub Releases:

- **macOS (Apple Silicon & Intel, signed & notarised):**
  [Lectern-macOS.dmg](https://github.com/stegra05/Lectern/releases/latest/download/Lectern-macOS.dmg) or via Homebrew:
  ```sh
  brew install --cask stegra05/tap/lectern
  ```
- **Windows (x64):**
  [Lectern-3.0.0-win-x64.exe](https://github.com/stegra05/Lectern/releases/download/v3.0.0/Lectern-3.0.0-win-x64.exe)
  *(Windows installers are currently unsigned; click **More info** then **Run anyway** if SmartScreen prompts.)*
- **Linux (x64):**
  [Lectern-3.0.0-linux-x86_64.AppImage](https://github.com/stegra05/Lectern/releases/download/v3.0.0/Lectern-3.0.0-linux-x86_64.AppImage)

Upgrading from Lectern v2? Installing v3 replaces `Lectern.app` cleanly and keeps every existing Anki deck untouched ([RFD 15](docs/rfd/0015-v2-to-v3-migration.md)).

## Getting started

1. Install [Anki Desktop](https://apps.ankiweb.net/) and the [AnkiConnect](https://ankiweb.net/shared/info/2055492159) add-on (code `2055492159`), and leave Anki open while sending.
2. Open Lectern and enter an [OpenAI API key](https://platform.openai.com/api-keys) (encrypted in your OS keychain; typical full course cost is $0.25 to $0.45 on `gpt-6-luna`).
3. Create a course and drop in your course folder. Lectern sorts lectures, past exams, and unrelated admin/exercise files automatically.
4. Pick your goal (`a pass`, `a good grade`, or `a top grade`), check the estimate, and click **Make my cards**.
5. Jump across concepts with `Cmd/Ctrl+K`, inspect or edit any card beside its slide, and click **Send to Anki**. Adding new lectures later builds and bills only the new PDFs.

## How it works

```
course folder ──> sort PDFs ──> read slides & exams ──> map topics & concepts ──> score facts
                                                                                        |
  Anki <── incremental send <── review & edit cards <── gate & deduplicate <── fill slots
```

Everything runs inside two focused workspace packages behind one typed boundary:

| Path | Role |
| --- | --- |
| `packages/engine` | Headless TypeScript pipeline: PDF reading, concept mapping, worth scoring, slot filling, quality checks, cost cap, and AnkiConnect delivery |
| `packages/app` | Native Electron + React shell with winding course tracks, concept ring maps, KaTeX card preview, quick jump (`Cmd/Ctrl+K`), and OS keychain storage |
| `design/` | Binding design kit ([`design/KIT.md`](design/KIT.md)), Anki Native templates & gallery, and icon sources |
| `docs/` | Architecture decisions as RFDs ([`docs/README.md`](docs/README.md)), [`architecture.md`](docs/architecture.md), and measured [`status.md`](docs/status.md) |
| `website/` | Static product landing page hosted at [`lectern.stegra05.com`](https://lectern.stegra05.com/) |

## Development

Requires Node 22+ and pnpm 11.

```sh
pnpm install
LECTERN_FAKE=1 pnpm --filter @lectern/app start   # run desktop app on offline fake models (free)
pnpm check                                       # eslint, prettier, typecheck, and unit tests
pnpm test:e2e                                    # Playwright Electron E2E specs
pnpm --filter @lectern/app package               # build distributable desktop installers
```

For contributor conventions, commit format, and live eval scripts (`packages/engine/eval`), read [`CONTRIBUTING.md`](CONTRIBUTING.md).

## History

Lectern started as a v1 Python/FastAPI/PyWebView prototype (archived on [`v1`](https://github.com/stegra05/Lectern/tree/v1)), was rebuilt in Tauri as single-lecture v2 (archived on [`v2`](https://github.com/stegra05/Lectern/tree/v2)), and grew into v3 for full multi-lecture courses driven by unseen past-exam benchmarks ([RFD 1](docs/rfd/0001-the-product.md) through [RFD 15](docs/rfd/0015-v2-to-v3-migration.md)).

## License

[MIT](LICENSE)
