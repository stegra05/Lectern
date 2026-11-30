# Lectern v3: architecture

How the code of `v3` works, written from the code. Why it is built this way is in the RFDs
(`docs/rfd/`, index in `docs/README.md`).

Lectern turns a course's lecture PDFs into Anki cards. A student creates a course, drops in one
PDF per lecture or the folder that holds them, states a goal, and the app writes cards and sends
them to Anki.

## 1. Layout of the repository

| Path | What it is |
| --- | --- |
| `packages/engine` (`@lectern/engine`) | The headless engine. Plain TypeScript, run by Node with type stripping. |
| `packages/app` (`@lectern/app`) | The Electron desktop app around the engine. |
| `design/` | Design kit (`KIT.md`) and card field contract (`cards/FIELDS.md`). |
| `docs/` | Decisions as RFDs (`rfd/`), this reference, and `status.md`. |

### Engine source tree

```
src/api.ts            boundary: createEngine(ports).run(command, emit, signal?), CommandSchema, Event
src/ports.ts          Store, PdfPort, ModelPort, AnkiPort, TemplatesPort
src/build.ts          survey, withoutFurniture, build and estimate pipeline, clash drop, save
src/ask.ts            metering, p-queue, and cost cap reservations
src/mapper.ts         slide reading (with inline worth) and fact grouping prompts/schemas
src/tree.ts           settleMap, concept vocabulary, left-out slides
src/plan.ts           pure card planner under goal budget
src/writer.ts         unified qa/cloze form fill and repair
src/cost.ts           estimate and reservation constants
src/course.ts         course folder shapes, paths, JSON/YAML read/write
src/library.ts        courses, course, cards, slide, create, add, removeFile, goal, delete
src/edit.ts           slots, edit, remove, write (single cards)
src/deliver.ts        AnkiConnect delivery (Lectern Q&A, Lectern Cloze v3)
src/cards/            model.ts (slots, fields, cardFields), validate.ts
src/adapters/         openai, pdfjs, node-store, node-templates, ankiconnect, memory-anki, offline
src/cli.ts            CLI: estimate, build, send (LECTERN_FAKE=1 supported)
anki/                 four card templates and style-native.css
```

## 2. Pipeline and Actors

1. **Survey (code):** Reads `slides/*.pdf` in course order, strips repeated slide furniture
   (`withoutFurniture`), renders PNGs, and emits `estimate` before any paid call.
2. **Read & Map (generative model):** Reads each slide (`askSlide`) including an inline
   `worth` score (1 to 3), groups facts into topics and concepts (`askGroups`), and settles the
   map (`settleMap`) preserving course vocabulary.
3. **Plan (code):** Picks the highest-worth facts (`plan`) under the goal budget (`pass` 0.5,
   `good` 1, `top` 1.8 cards/slide).
4. **Write & Check (generative + code):** Fills unified `qa` or `cloze` forms
   (`createWriter`), validates limits, logistics, and rules (`validateSlots`), repairs up to
   twice, drops exact twins, and saves each lecture atomically (`cards.yaml`, `lecture.json`,
   `course.json` last).
5. **Send (code via AnkiConnect):** Installs/upgrades `Lectern Q&A` and `Lectern Cloze v3` note
   types, uploads slide PNGs, creates per-lecture subdecks, and tracks sent note IDs in
   `anki.json`.

## 3. App Architecture (`packages/app`)

- `src/shared/contract.ts`: Re-exports engine boundary types.
- `src/main/`: Electron window, IPC bridge (`engine:run`), key storage (`safeStorage`), and
  quit-safety while a build or send is active.
- `src/renderer/src/store.ts`: Single Zustand store, including `searchCards` for instant
  course-wide search and filtering.
- `src/renderer/src/course/CourseWorkspace.tsx`: Coloured lecture cards, readable topic/concept
  outlines, and `Cmd/Ctrl+K` course-wide search with `All`, `Not in Anki`, `Q&A`, `Gap`, and
  `Yours` filters.
- `src/renderer/src/course/panels/CoursePanel.tsx`: Unified setup, goal selector, file management,
  and course summary/delete panel.
- `src/renderer/src/course/panels/CardEditor.tsx`: Unified `qa` and `cloze` editor with live
  `<mark>` and KaTeX math preview.
