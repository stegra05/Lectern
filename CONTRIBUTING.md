# Working on Lectern v3

## Setup

Node 22 or newer and pnpm 11. `pnpm install` also points git at `.githooks/`, whose pre-commit
hook checks staged package files with Prettier and ESLint.

| Command                                                       | Does                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------ |
| `pnpm check`                                                  | lint, format check, typecheck and unit tests, all packages   |
| `pnpm test:e2e`                                               | builds the app and drives it with Playwright, offline        |
| `pnpm --filter @lectern/app package`                          | an installer for this computer in `packages/app/dist`        |
| `pnpm format`                                                 | Prettier over `packages/`                                    |
| `LECTERN_FAKE=1 pnpm --filter @lectern/app start`             | the app on offline models and an Anki in memory              |
| `pnpm --filter @lectern/engine cli <command> <course folder>` | the engine from a command line (`estimate`, `build`, `send`) |

`cli build` spends money on the OpenAI account of `OPENAI_API_KEY`. Every test runs on the
offline models; live tests run only with `LECTERN_LIVE=1`.

### Headless scratch-Anki verification

To verify real AnkiConnect delivery (`Lectern Q&A` and `Lectern Cloze v3` note types, subdeck
creation, slide media storage, incremental sends, and in-place card edits) against an isolated
headless Anki profile (`aqt==26.9.4` via `uv`, never touching your real Anki profile or port `8765`):

```sh
scripts/scratch-anki-smoke.sh
```

Set `ANKI_CONNECT_DIR` if AnkiConnect (`2055492159`) lives outside the default macOS Anki add-on
folder, and `ANKI_SMOKE_PORT` (default `8766`) to override the temporary AnkiConnect port.

## Releases

`pnpm --filter @lectern/app package` builds an installer for this computer into
`packages/app/dist` (add `--mac --arm64`, `--win` or `--linux` to pick). A tag that starts with
`v3.` on a `v3` commit builds the macOS, Windows and Linux installers in CI and puts them in a
draft prerelease named after the tag, which also sets the version:

```sh
git tag v3.0.0-alpha.1 && git push origin v3.0.0-alpha.1
```

v2 releases are `v2.x` tags on `main`. A tag runs the workflows of the commit it points at, so a
`v3.` tag on a `v3` commit runs only this one, and the draft is marked a prerelease so v2 stays
the latest download. When the Apple Developer secrets (`CSC_LINK`, `CSC_KEY_PASSWORD`,
`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) are configured in repository secrets,
CI signs and notarises the macOS installer (`Lectern-macOS.dmg`); otherwise it falls back to an
ad-hoc macOS build. Windows installers are unsigned for now.

## Issues and the board

Work is planned as issues on the [roadmap board](https://github.com/users/stegra05/projects/3),
one per piece of work, filed with the Task form ("What and why", "Done when"). Each issue has a
type (Feature, Quality, Verify, Decision, Chore, Bug), an Area, a Size, and a milestone for the
release it ships in; issues in the current release also get a Priority. `costs money` marks work
that spends money, and "blocked by" links show what has to come first. New issues join the board
in Backlog by themselves. `.claude/skills/roadmap/board.sh` reads and edits the board from the
command line, and `.claude/skills/roadmap/SKILL.md` describes the whole system.

## Pull requests

Every change reaches `v3` through a pull request, and CI must pass: lint, format, typecheck and
unit tests, plus the app's end-to-end test. CI scopes those checks to what changed: non-code
changes skip code jobs, app-only changes skip engine checks, engine-only changes run
`course.spec.ts` as a smoke end-to-end check only when engine code used by the app changes, and
`workflow_dispatch` runs the full suite. The pull request description names the issue it finishes
with "Closes #N". The issue then closes, and moves to Done, when the pull request merges into `v3`.

A pull request does one thing and stays under 1,000 changed lines, so it can be read in one
sitting. Whole-file deletions and renames do not count against that. Work larger than that is
a stack of pull requests, each on top of the one before, with GitHub's
[stacked pull requests](https://github.com/github/gh-stack):

```sh
gh extension install github/gh-stack     # once
gh stack init --base v3 engine-ranking   # first layer
# commit
gh stack add engine-ranking-tests        # next layer on top
# commit
gh stack submit                          # push every layer and open its PR
gh stack rebase                          # after v3 or a lower layer moved
```

Review and merge from the bottom of the stack up.

Commit messages: `type(scope): what changed`, with types `feat`, `fix`, `docs`, `build`, `ci`,
`chore`, `test`, `refactor` and scopes `engine`, `app`, `design`. A pull request that changes
what is true in `docs/status.md` updates it, and one that changes a decision updates its RFD
(`docs/README.md` says how to write one).

## Writing

Plain words in docs and interface copy, no em-dashes. Write what a thing does, not how clever
it is.
