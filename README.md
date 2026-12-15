# Lectern

A course of lecture PDFs in, a trustworthy Anki deck out, made by cheap models.

The student creates a course, drops in a folder of lectures and past exams, states a goal, and Lectern writes atomic cards with subdecks and tags, shows each card next to its slide, and sends the deck to Anki. The method lives in tooling and presets; the model only fills slots.

- **Download:** [lectern.stegra05.com](https://lectern.stegra05.com/) or `brew install --cask stegra05/tap/lectern` (macOS signed and notarised; Windows and Linux installers on [Releases](https://github.com/stegra05/Lectern/releases)).
- **Status:** [`docs/status.md`](docs/status.md).
- **Previous v2 release:** archived on branch [`v2`](https://github.com/stegra05/Lectern/tree/v2).

## Quick start

Needs Node 22 or newer and pnpm 11.

```sh
pnpm install
LECTERN_FAKE=1 pnpm --filter @lectern/app start   # the app on offline models, nothing is paid
pnpm check                                       # lint, format, typecheck, unit tests
pnpm test:e2e                                    # the app end to end
```

Without `LECTERN_FAKE` the app asks for an OpenAI key on first run.

## Layout

| Path              | What                                                                               |
| ----------------- | ---------------------------------------------------------------------------------- |
| `packages/engine` | headless engine: reads a course folder, makes and checks cards, sends them to Anki |
| `packages/app`    | Electron app around the engine, through its one boundary                           |
| `docs/`           | decisions as RFDs, how it is built, what works today                               |
| `design/`         | design kit, card field contract and gallery, app icon, mood board                  |

## Docs

| Document                                           | Read it for                               |
| -------------------------------------------------- | ----------------------------------------- |
| [`docs/README.md`](docs/README.md)                 | the RFDs: every decision and why          |
| [`docs/status.md`](docs/status.md)                 | what works today and what is unverified   |
| [`docs/architecture.md`](docs/architecture.md)     | how the code works, written from the code |
| [`design/KIT.md`](design/KIT.md)                   | the binding design kit                    |
| [`design/cards/FIELDS.md`](design/cards/FIELDS.md) | the fields of a card                      |

How to work on it: [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

MIT, see [`LICENSE`](LICENSE).
