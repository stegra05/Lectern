# RFD 5 · Decision models judge, and only measured checks act

|           |                                                                   |
| --------- | ----------------------------------------------------------------- |
| **State** | decided                                                           |
| **Date**  | 2026-11-14, checks cut 2026-11-16, sort measured again 2026-11-17    |
| **Code**  | `packages/engine/src/decide.ts`, `adapters/openai.ts`             |

> **In one breath.** Every yes-or-no question goes to a cheap decision model, but nobody knows
> how accurate it is. A check runs only with a measured threshold, and then it acts.

## Decision

- **Closed questions go to a decision model**: kind of fact, worth of a fact, organisation,
  exam-context dependence (`needsExamContext` on exam cards), and the kind of an added file, unless
  its name already keeps it out (see below).
  OpenAI's `POST /v1/decisions` on `gpt-6-luna` (GA since 2026-10-22; raised from 200 to
  400 questions per request, verified live 2026-12-14, so the adapter sends 400). Google's `gemini-decision-1` exists
  but has no adapter. Neither returns explanations or publishes accuracy. About 2,000
  decisions for a course cost two to three cents.
- **The input is as small as the question.** A card alone for the organisation check, one fact
  alone for its worth.
- **A check runs only with a measured threshold, and it acts.** A strong model labels examples,
  Steffen or an audit verifies them, and a threshold is set. A check that only flags is not run.
  Two post-gate card checks run today: at `0.2` or more (`ORGANISATION_THRESHOLD`), a card about
  course organisation is dropped without repair; for exam cards other than `cloze-list`, at
  `0.15` or more on the question alone (`EXAM_CONTEXT_THRESHOLD`, calibrated across 25 exam
  questions on `gpt-6-luna`), a card that needs unseen paper context is dropped without repair.

## Why

Measured on 2026-11-15 (1.5 cents, built positives and negatives):

| Check                  | Whole lecture as input       | Smallest input                  |
| ---------------------- | ---------------------------- | ------------------------------- |
| Slide supports card    | 50 of 66 wrong accepted, 61% | slide alone: 12 of 66, 90%      |
| Concept belongs        | 5 of 55 wrong accepted, 95%  | concept's slides: 0 of 55, 99%  |

With a whole lecture as input, yes/no questions say yes to nearly everything. As a grader
over 1,150 cards (10.8 cents): organisation separates at 0.88, slide meta at 0.92, worth at
0.87. "An exam could ask this" put every card above 0.9 and is useless.

Flags found little: in the concept-preset run, 21 of 24 flagged cards were sound. A flag nobody
can trust is noise, so the flag-only checks were removed.

## The kind of an added file

When a student adds files without saying what they are, a course folder for instance, each PDF
is sorted into one of eight kinds (`sort.ts`): lecture slides, lecture notes, past exam, exam
solution, exercise sheet, exercise solution, reading, course organisation. Only lecture slides
and past exams come in; everything else stays out of the course and is listed in the setup
panel, where the student can add a file by hand.

- **A name can keep a file out, never let it in.** File and folder names that say exercise,
  solution, notes, reading or organisation ("Übung", "Lösung", "Skript", "Readings",
  "Syllabus") keep the file out unread. A name that says lecture or exam decides nothing: the
  model reads the first pages. The costs are not alike. A file kept out wrongly costs the
  student one click, a wrong lecture costs a build, and a wrong exam paper skews which
  questions count as asked. On the 58 PDFs of the Entrepreneurship folder the names put 39 on
  the exam shelf and 9 of them were none: three "Rules for the ... exam" sheets, an "Exam
  Playbook", three case texts and two copies of a midterm. On 740 PDFs of Steffen's real
  course folders the name rules named a kind for 536.
- **The same file comes in once.** A file whose content the course already holds, under any
  name, stays out (sha256 of the bytes), so a paper kept twice does not double how often its
  questions were asked. It is caught before the model is asked, so adding a folder again pays
  nothing for what it took in before. A copy that differs in its bytes, a graded scan of the same midterm
  for instance, is not caught.
- **Junk is dropped unseen.** A file inside a hidden folder or a code project (`.venv`,
  `node_modules`, `build`) is not even listed: 14 of the 740.
- **The model reads every file a name does not keep out**: the file name and the first three
  pages, or the first page as a
  picture when they hold no text. One choice question over the eight kinds; the chosen kind
  is taken from `SORT_THRESHOLD` on, and below it the file stays out as unsure. A stray PDF
  never becomes a lecture; a lecture left out is listed and added with one click.
- **A failed request costs one file, a failed account the add.** A request the provider rejects
  for what one file holds leaves that file out as unsure and the others go on. A rejected key,
  an account without credit or no connection stops the add before anything is written, with
  what to do before adding the files again.
- **One choice, not eight predicates.** The first run on a real folder (2026-11-16,
  Entrepreneurship, 58 PDFs, 56 requests, 0.96 cents) asked one predicate per kind and took
  the most likely. All 11 decks and all 22 exam papers came in, the three exam rule sheets,
  the playbook and the case texts stayed out, the four midterm assignments were read as
  exercises and stayed out, and a one-page board picture came in as a lecture at 0.77. But
  predicates are judged one by one: an exam paper with a rules cover page scored 1.00 as exam
  and up to 1.00 as organisation, so the pick rested on a few hundredths or on the order of
  the kinds. With one choice the kinds share one whole, and a file that could be two kinds
  gets a low probability and stays out as unsure. On the same folder (0.38 cents) the choice
  put all 11 decks and all 22 papers on their shelves at 0.98 or more, the rule sheets at
  0.98 as organisation, and the three case texts that were unsure before as readings at 0.83
  or more. Two weak spots remain. The four midterm assignments, take-home case questions, are
  split: two in as exams at 0.60 and 0.78, two out as exercises at 0.64 and 0.82. The
  one-page board picture comes in as a lecture at 1.00, so no threshold keeps it out.
- **A midterm stays out by its name.** Steffen's call on the split: in his courses a midterm
  is a graded take-home assignment, not a paper whose questions come back, so "Midterm" in a
  name reads as an exercise and the file is kept out unread. A course whose midterm is a real
  exam adds it by hand as a past exam.
- **The threshold decides nothing on the two folders measured, so it stays 0.5**
  ([#219](https://github.com/stegra05/lectern/issues/219)). `eval/sort-files.ts` sorts
  labelled files as an add does, under their path inside their label folder, and reads the
  threshold on the files the model saw. Run on 2026-11-16 (`gpt-6-luna`, 0.0031 dollars) on
  Steffen's Entrepreneurship course folder: 57 PDFs (his own submitted midterm left out),
  labelled by the folder each file sits in: 11 slides, 25 exam papers (8 post-Covid, 14
  pre-Covid, 3 Covid-version question sheets), 6 exercise (4 midterm assignments, a copy of
  one, his own mock papers), 8 reading, 6 organisation, 1 notes (a one-page board picture).
  12 were kept out by their name and never sent (5 exercise, 5 reading, 2 organisation), none
  of them a lecture or an exam. The model read 45. At every threshold from 0.3 to 0.9 the
  result is the same: 43 of 45 on the right shelf, no lecture and no exam lost, 2 let in; all
  36 lectures and exams came in. The two let in are sure answers: the one-page board picture
  as slides at 1.00, and the mock papers of his own study kit as an exam at 0.97. The lowest
  probability of any file was 0.64, and only 2 of the 45 were below 0.9. No threshold catches
  a sure wrong answer. The student can move such a file between lectures and past exams, or
  take it out of the course, while it has no cards. Limits: one folder, the same one the rules were shaped on, so nothing here is
  held out; 45 files. The results are in `eval-results/sort-files/sort.json`, not in git.
  A second folder, Grundlagen Datenbanken, in German (2026-11-17, 0.0015 dollars), is the first
  held-out measurement: it was not used to shape the rules. 57 PDFs, labelled by the folder
  each file sits in: 21 slides, 6 exam papers, 2 exam solutions, 22 exercise sheets, 5 exercise
  solutions, 1 organisation. 30 were kept out by their name and not sent, none of them a lecture
  or an exam; among them are 19 exercise files that sit in a folder named "Klausuren/Übungen".
  The model read 27, and 27 of 27 are on the right shelf at every threshold from 0.3 to 0.9: no
  lecture lost, no exam lost, nothing let in. Two folders, 102 files, two courses and two
  languages are measured; other courses are not.

## Given up

- **The checks that only flagged**, removed until calibrated ([#105](https://github.com/stegra05/lectern/issues/105)):
  slide support, concept belongs, same concept, same card, kind of slide, and the copy check.
- **A decision check for "leans on the slides".** The word rule beat it.
- **"An exam could ask this" and "the answer answers the question"** as grades (0.67).
- **A small generative model as a stand-in** where a provider has no decision API. Not built.

## Open

- Calibrate those checks one by one, and give the concept check its own slides:
  [#105](https://github.com/stegra05/lectern/issues/105).
