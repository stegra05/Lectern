# Lectern v3: status

What is true today. Update it in the pull request that changes it. What comes next lives on the
[roadmap board](https://github.com/users/stegra05/projects/3), not here. Last updated 2026-12-15.

## Design

The binding kit is `design/KIT.md`. The look is native per system, with light and dark, lecture
colours and a winding track, a full-width map that never reshuffles, a slim bottom bar, one side
panel for all details and mind maps as rings. Cards come in one design, Native. The card gallery
is `design/cards/gallery.html`, built by `design/cards/build.py`; the app icon is made by
`design/icon/export.sh`. The decisions behind all of it are the RFDs in `docs/rfd/`, indexed in
`docs/README.md`.

## Engine

`packages/engine` runs the whole pipeline on real slides: reading slide by slide with pictures,
a map of topics, concepts and facts (with near-identical facts merged via
`mergeNearDuplicateFacts`), a kind and a worth score for every fact, the worth deciding
which facts get cards under the goal and per-concept role caps (`cloze-list`: 2, `contrast`: 3,
`diagram`: 1), cards written per fact and checked (including single-dimension contrast checks),
an organisation check
that drops course administration, twins dropped (the same words in the same order), past exam questions turned into cards, and
sending to a real Anki. One preset, `CONCEPT`, serves every course. How the code works:
`docs/architecture.md`.

Each lecture is saved as soon as its cards are checked, so a stopped run keeps the lectures it
finished and building again pays only for the rest. Any failure of a build stops its model calls
at once, and the run record counts the calls that were under way.

`cards.yaml` holds each card as plain-text slots and where it comes from; one function builds the
field HTML, at send and for the preview. A course built before this is built again. The cost cap counts calls in flight at their estimate, so a run cannot start a call that would pass it, without a per-call output token limit.
Commands that write to one course run one after the other, and an edit during a build is refused.
A PDF that cannot be read (password or damaged) is named with the reason and left out, and the
rest of the course builds. Concept ids keep letters of any script and tell C, C++ and C# apart. A
cloze gap keeps its place in the sentence. A refused, failed or rejected model call is worded in
plain words. The command line honours `LECTERN_FAKE=1` like the app and is tested on the offline
models.

On the 11 Entrepreneurship decks with 18 past papers a build took 35 minutes four calls at a
time and lecture after lecture. Measured on the code before v3's cuts
([#199](https://github.com/stegra05/lectern/issues/199)): with the calls of all lectures in one
queue, pictures sent once as files, pacing to the key's tokens a minute and the faster tier for
the maps, about 11 minutes; with up to three cards of a concept a writing call, each seeing only
its own slides' pictures, 6.4 to 7.1 minutes for about 39 cents. On v3 itself, a run took 6.3
minutes for 42 cents and 661 cards. The map of the lectures, one after the other, is now most of
the time.

The eval (`packages/engine/eval`) scores a deck two ways: on the marks of past papers its build
never saw (`bench.ts`), and against Steffen's reference deck (`refdeck.ts`). On the four newest
Entrepreneurship papers three builds of v3 of 2026-11-16 hold 46.0%, 51.2% and 48.5% of the
marks (mean 48.6), a build of 2026-11-15 with cards from the older papers 43.8%, and a build
from slides only 31.3%. Builds of the same code differ by several points, so a change counts
only above about 6 points with three builds a side. `bench.ts gate` gives one verdict on a change:
better only above that bar and with the deck no bigger, the answers no longer and the build
no costlier. The papers of 2022 to 2024 are a dev set to tune on, the four newest the test set
([RFD 14](rfd/0014-the-quality-bar.md)). `blind.ts` draws the blind sample against the reference
deck and scores the answers. On 2026-12-14 Steffen completed the blind comparison
([#137](https://github.com/stegra05/lectern/issues/137); 28 of 60 told apart, 47%, 17 Lectern
preferred, 33 reference, 10 equal), approved the exam rubric
([#264](https://github.com/stegra05/lectern/issues/264)), and verified OpenAI billing
([#187](https://github.com/stegra05/lectern/issues/187); 25.20 billed of the 50-dollar eval
budget).

The default model is `gpt-6-luna`: one build with `gpt-6.1-terra` held 47.5% of the dev marks for
about seven times the cost ([RFD 6](rfd/0006-money.md)).

Engine unit tests pass on the offline models (`pnpm check`); live OpenAI tests are skipped unless `LECTERN_LIVE=1`.

## App

`packages/proxy` is the Cloudflare Worker (`lectern-proxy`) at `https://api.lectern.stegra05.com` backed by an EU (`weur`) D1 database and Cloudflare Email Sending ([RFD 16](rfd/0016-hosted-models.md)). It authenticates students via Better Auth (`emailOTP` + `bearer`) with a pilot invite gate, forwards only `/v1/responses` (forcing `store: false`), `/v1/decisions`, and `/v1/files` (clamping `expires_after` to `3600` seconds), meters usage in integer microcredits (`90` credits per USD), strips client IPs from session creation, purges usage rows older than 90 days on a daily schedule, and supports self-serve account deletion. Proxy tests run against a fake upstream and an in-memory `node:sqlite` D1 shim.

`packages/app` is the base prototype on the engine's one boundary: hosted first-run Email OTP + pilot invite sign-in, courses, files and goal, the run with the real phases, the result track, a lecture as rings, `Cmd/Ctrl+K` quick jump across built lectures, concepts and loaded cards, cards in the side panel with inline filtering, changing, removing and writing a card, course details with changing the goal, credits spent, and deleting the course, settings with account email, remaining credits, privacy policy link, sign out, and account deletion, sending to Anki, past exam papers added in the course setup, in light and dark. Formulas are typeset in the card preview, and long courses fit on the course card. The app can be used with the keyboard from sign-in to a changed card. App unit tests and Playwright tests pass on the offline models; screenshot specs run only with `LECTERN_SHOTS`. `pnpm --filter @lectern/app shots` takes pictures of the screens into `out/shots`. `pnpm --filter @lectern/app package` builds an installer with the Anki note type files inside it; the macOS one, opened from its dmg on this Mac, reached the first-run screen and found its templates. A `v3.*` tag builds `Lectern-macOS.dmg` (with Hardened Runtime entitlements and CI signing/notarisation via Apple Developer ID secrets, verified on `v3.0.0-alpha.2`), plus unsigned Windows and Linux installers into a draft prerelease ([`CONTRIBUTING.md`](../CONTRIBUTING.md)).
`update-tap.yml` carries Homebrew cask bumps (skipping prereleases) to `stegra05/homebrew-tap`
(`https://lectern.stegra05.com/`), with Windows SmartScreen accepted for `v3.0`
([#191](https://github.com/stegra05/Lectern/issues/191)) and the v2-to-v3 migration bridge via
`v2.19.0` documented in [RFD 15](rfd/0015-v2-to-v3-migration.md)
([#185](https://github.com/stegra05/Lectern/issues/185)).
The Native Anki templates passed visual inspection across all 14 gallery samples in light and night
mode inside real Anki Desktop (`aqt` 26.9.4 Qt WebEngine, Chromium 140), while mobile and AnkiWeb
remain unverified ([`design/cards/NOTES.md`](../design/cards/NOTES.md),
[#134](https://github.com/stegra05/Lectern/issues/134)).

A whole course folder, dropped or chosen in the course setup, is sorted into lectures and past
exams; the threshold of the sort was measured on two folders. The setup panel lists the rest as
left out, adds a left-out file by hand, and moves a file without cards between lectures and past
exams or takes it out of the course again. A file that cannot be read is named in the panel with
what to do.

A course can be deleted, which leaves its deck in Anki, renamed in the app while leaving any
sent Anki deck untouched, and its goal changed for the lectures
added later. Closing the window during a build or send
only hides it on macOS. Quitting then asks first and stops the command at a safe point, so a cut
build keeps its run record and a cut send keeps its record of notes.

On 2026-12-15 the full 10+1 Entrepreneurship course ran through the Electron app into an
isolated real Anki Desktop profile (`aqt` 26.9.4 + AnkiConnect on port 8766,
[#229](https://github.com/stegra05/Lectern/issues/229)):

- First run (10 slide decks totaling 337 slides plus 8 past papers, goal "a good grade", `gpt-6-luna`):
  estimated `$0.445`, actual `$0.287` (`€0.30` shown), finished in 262.3 s, built 361 cards (11
  dropped). All 361 arrived in 10 subdecks with `lectern-id` tags and 142 slide PNG media files
  (346 slide-backed notes; 15 off-slide exam notes labeled as not on slides).
- Second run (11th lecture, Session 8, 19 slides added incrementally): estimated `$0.018`, actual
  `$0.020` (`€0.05` shown), finished in 45.7 s, built only Lecture 11 (25 new cards, 1 dropped).
  Sending added subdeck 11 (386 total notes across 11 subdecks) with zero field changes across any
  of the 361 earlier notes.

## Unverified

- Hosted proxy (`packages/proxy`) live end-to-end builds with real OpenAI traffic, transactional emails from `noreply@lectern.stegra05.com`, and the 3-to-5 student closed pilot ([#204](https://github.com/stegra05/Lectern/issues/204)).
- Past papers added after a course's lectures are built change no card already made; they count
  only for lectures built later. In a model audit of the 34 off-slide exam cards in `v3tip-1`
  against the reference deck (2026-12-14, [#188](https://github.com/stegra05/Lectern/issues/188)),
  22 were accurate, 8 imprecise and 4 wrong; Steffen confirmed 10 of 10 spot-check verdicts on
  2026-12-14. Standalone off-slide exam answers now route to `gpt-6.1-terra` with an explicit
  `"not on slides"` label in Anki and the app (#188), though a live `gpt-6.1-terra` audit against
  `reference.json` has not been run yet.
- On Grundlagen Datenbanken (`6` past papers), filtering scenario-dependent exam tasks and
  unanswerable exam cards (`#342`) raised the stand-alone share of off-slide exam cards in an
  independent model audit from `11` of `28` (`39%`, `gdb-1`) to `8` of `8` (`100%`, `gdb-342-v2`,
  `$1.40`), after skipping `54` tasks as scenario-dependent and dropping `19` card drafts via
  `ask.needsExamContext`; the `49` on-slide exam cards of `gdb-342-v2` were not audited.
- The Entrepreneurship exam rubric is verified; rubrics do not exist for other courses yet.
- The dev baseline (three builds of v3 at `aaaf741` on the 14 papers before 2022) holds a mean of
  51.0% on the dev papers (53.8%, 46.0% and 53.1%) under Claude Haiku judges and 45.1% on the
  test papers (initially 46.7%, 44.4% and 44.2% under `flash_lite`; restored and re-judged
  cleanly under Gemini `flash` to 46.3%, 43.3% and 45.8%, mean 45.1%, sd 1.58). Re-judged
  apples-to-apples under Gemini `flash` on `rubric-dev.json` (in
  `eval-results/bench/entrepreneurship-flash/`), the dev baseline holds 45.6%, 37.3% and 44.8%
  (mean 42.6%, `-8.2` points stricter than Haiku on identical `v3tip-run1` cards). The merges of
  2026-11-16 and #256 both read unclear on the gate with every guard holding, and #110 read
  `unclear` (`43.3%` vs `42.6%`, `+0.7` points where `8.4` is believable) with all five guards
  holding (`tokens written` `-12.3%`, `diagram` halved `49 -> 24..26`); no change has passed the
  gate as `better`.
- The sort of added files is measured on two folders. On the Entrepreneurship folder, which its
  rules were shaped on, 43 of 45 files the model read were on the right shelf at every threshold
  from 0.3 to 0.9, all 36 lectures and exams in, 2 other files let in as sure answers. On
  Grundlagen Datenbanken, in German and not used to shape the rules, 27 of 27 were on the right
  shelf at every threshold, nothing let in. Other courses are unmeasured. A file let in wrongly
  is taken out by hand while it has no cards.
- AnkiDroid, AnkiMobile, and AnkiWeb card rendering remain unverified; desktop Qt WebEngine passed
  across all gallery cards (`design/cards/NOTES.md`,
  [#134](https://github.com/stegra05/Lectern/issues/134)).
- Since the cards are stored as slots, the lead-in highlight of a cloze list is gone (about one
  cloze list in ten had one), and courses built before must be built again.
- The hidden window on macOS during a build has been tried by hand only; no committed test covers
  it, as CI runs Linux.

## Not built

Each is an issue on the roadmap board: more card designs (#193), presets for other kinds of
course (#194), Copy for chat (#195), calibrating further checks (#105), typed answers (#128).
