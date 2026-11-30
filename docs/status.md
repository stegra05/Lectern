# Lectern v3: status

What is true today. Update it in the pull request that changes it. What comes next lives on the
[roadmap board](https://github.com/users/stegra05/projects/3), not here. Last updated 2026-11-30.

## Design

The binding kit is `design/KIT.md`. The look is native per system, with light and dark, lecture
colours, a responsive course workspace with instant search and topic/concept outlines, a slim
bottom bar, and one side panel. Cards come in one design, Native, across two card kinds (`qa` and
`cloze`). The decisions behind it are the RFDs in `docs/rfd/`, indexed in `docs/README.md`.

## Engine

`packages/engine` runs the pipeline on lecture PDFs: reading slide by slide with pictures and
inline worth scoring, grouping into topics and concepts, planning cards under the goal budget,
writing cards in two Anki-native forms (`qa` and `cloze`), validating limits and course-logistics
rules, dropping exact twins, and sending to Anki. How the code works: `docs/architecture.md`.

Each lecture is saved as soon as its cards are checked, so a stopped run keeps the lectures it
finished and building again pays only for the rest. Any failure of a build stops its model calls
at once.

`cards.yaml` holds each card as plain-text slots (`kind`, `front`, `back`, `extra`, optional
`code` and `showSlide`) and where it comes from; `cardFields` builds the field HTML at send and
for the preview.

Engine tests: 18 pass, 1 skipped (live only, `LECTERN_LIVE=1`).

## App

`packages/app` is the Electron shell on the engine's one boundary: first run, courses, unified
course setup/details panel, the run with the real phases, a searchable course workspace
(`Cmd/Ctrl+K`, filters for `Not in Anki`, `Q&A`, `Gap`, `Yours`), readable topic/concept outlines
per lecture, cards in the side panel with a unified `qa`/`cloze` editor and live KaTeX preview,
settings with the OpenAI key, and sending to Anki.

App tests: 29 unit tests and 4 Playwright e2e specs pass on the offline models.
