# Lectern v3

Course of lecture PDFs in, trustworthy Anki deck out, made by cheap models (`main` holds shipping v3; `v1` and `v2` are archived branches).

## Layout & Docs
- `packages/engine`: headless TypeScript engine (`src/api.ts` is the sole boundary).
- `packages/app`: Electron shell talking to the engine via `src/shared/contract.ts`.
- `docs/`: RFDs (`rfd/`), `status.md`, `architecture.md`, `README.md` (index). Update relevant RFDs and `docs/status.md` in the same PR when behavior or decisions change (keep test counts out of `docs/status.md`; CI enforces passing tests); track remaining work as GitHub issues, not doc notes.
- `design/`: design kit (`KIT.md`, binding), card field contract/gallery (`cards/`), icon, mood board.
- Roadmap board: `.agents/skills/roadmap/SKILL.md` + `board.sh`. Start issues only from `Agent queue` (`board.sh view "Agent queue"`), set to `In progress`, and wait for Steffen's yes on `Decision`, `Verify`, or `costs money`. PRs reference `Closes #N`.

## Commands
```sh
pnpm install
pnpm check                                   # lint, format check, typecheck, unit tests
pnpm test:e2e                                # app e2e on offline models
LECTERN_FAKE=1 pnpm --filter @lectern/app start
pnpm --filter @lectern/engine cli estimate <course folder>
LECTERN_FAKE=1 pnpm --filter @lectern/engine cli build <course folder>
```

## Working Rules
- One concern per PR, under 1,000 changed lines (use `.agents/skills/gh-stack/SKILL.md` for larger stacks on `main`).
- Commits: `type(scope): what changed` (`feat fix docs build ci chore test refactor`; scopes `engine app design`).
- Autonomy: agents may push branches, open PRs, and merge into `main` once CI passes, every "Done when" has PR-body evidence, and the diff was reviewed by a separate session. Direct pushes to `main`, releases, and spending money require Steffen's explicit go.
- Keys & testing: paid runs only via `cli build` on OpenAI after giving an estimate; keys live in macOS keychain (`Lectern` / `openai_api_key`) passed via env var, never files. Tests use `LECTERN_FAKE=1` offline fakes only.
- Card quality claims require measured evidence via `.agents/skills/exam-bench/SKILL.md` (RFD 14).
