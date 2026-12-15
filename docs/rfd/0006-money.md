# RFD 6 · Every run says its price first

|           |                                                       |
| --------- | ----------------------------------------------------- |
| **State** | decided                                               |
| **Date**  | 2026-11-14, default model measured 2026-11-17, bill checked 2026-12-14 |
| **Code**  | `packages/engine/src/cost.ts`, `ask.ts`, `adapters/openai.ts` |
| **Detail**| [architecture, section 5](../architecture.md#5-where-money-is-spent-the-estimate-and-the-cap) |

> **In one breath.** An estimate before the first paid call, a cap at three times that,
> OpenAI only, `gpt-6-luna` as the default model, and 50 dollars for evals.

## Decision

- **Estimate first.** `estimate` is a pure function of characters, slides, pictures, the goal
  and the price lists. It calls no model; the app shows it in euros, rounded up to a coarse step.
- **Cap.** `max(3 × estimate, 0.25 dollars)`, or the command's own `--cap`. The cap counts
  calls in flight at their estimate: each call reserves its expected cost before it starts (its
  input by the estimate's measures, its reply at the estimate's figure for that kind of call),
  and the reservation is settled with the real cost when the call ends. A call that would take
  what is spent plus what is reserved above the cap does not start, and the build fails. Requests
  carry no per-call `max_output_tokens` limit (decided in #303: avoiding truncated builds
  outweighs a hard token ceiling), so a run can pass the cap only by how far replies already in
  flight run past their estimate, or by a decision request's repeated input. The lectures finished
  by then stay saved, so building again pays only for the rest.
- **A stopped run records its cost** in `runs/NNN.json` like any other run, marked `failed`. A
  run stopped by quitting the app too: the app asks first, then waits for the calls under way.
- **OpenAI only, for now.** Steffen has credits there. The Anthropic adapter was removed.
  Desktop builds route through Lectern's hosted proxy ([RFD 16](0016-hosted-models.md),
  [#101](https://github.com/stegra05/lectern/issues/101)), while the CLI and evals keep
  `OPENAI_API_KEY` directly.
- **Paid runs only through the engine**, each preceded by its estimate, within the 50 dollars
  he set for evals. Any other paid run needs his yes. Keys come from the macOS keychain by
  environment variable, never from a file.
- **Sorting added files is the one paid call outside a build.** A file whose name does not
  keep it out costs one decision request of about 700 tokens, under a hundredth of a cent
  (56 files of the Entrepreneurship folder: 0.38 cents); a course folder of a hundred such
  files costs under a cent. It has no estimate first and its cost is not recorded,
  since showing a price for it would cost the student more attention than it costs money.
- **`gpt-6-luna` is the default model** for writing and for decisions
  ([#130](https://github.com/stegra05/lectern/issues/130)); Steffen accepted this reading on
  2026-11-17 and confirmed on 2026-12-14 (D6) to ship `v3.0` on `gpt-6-luna` (`low` effort) with
  `gpt-6.1-terra` reserved for off-slide past exam answers ([#188](https://github.com/stegra05/Lectern/issues/188)).
  Stronger cheap model benchmarks (`gpt-6-luna` `medium`, `Claude Haiku 5.5`, `Muse Ember 1.1`)
  wait until after `v3.0`, and `gpt-6.3-astra` `low` is ruled out for full builds on cost.
  One build with `gpt-6.1-terra` as the writing model, on the same decks, papers and goal and
  judged the same way (2026-11-17), held 47.5% of the marks of the dev papers with 656 cards and
  137,583 tokens written, and cost 2.37 dollars against an estimate of 4.03. `gpt-6-luna` holds a
  mean of 51.0% over three builds at about 0.33 dollars a build ([RFD 14](0014-the-quality-bar.md)).
  One terra build against three luna builds reads unclear (a difference of -3.5 where 21.3 is
  believable). Terra costs about seven times as much and its one build sits inside the spread of
  luna's. Limits: one terra build; decisions stayed on `gpt-6-luna` in both; the measure is exam
  marks on the dev papers, not recall against the reference deck, and no defect count was made; only
  the two models the engine has prices for were tried.
- **The prompt cache is set on purpose**: an explicit breakpoint, the same reply form and
  effort, and the first card of each type runs ahead to fill the cache.
- **Calls are paced to the key's tokens a minute.** A key's limit counts cached input too, so
  caching lowers the bill, not the ceiling. The writing model's calls wait until the last
  minute leaves room, at 90 percent of the limit the provider reports with its first answer.
  On the eval key (5,000 requests and 2 million tokens a minute, measured 2026-11-16) a build
  sent without pacing was stopped by rate limits ([#199](https://github.com/stegra05/lectern/issues/199)).
- **The calls everything waits for go on the faster tier**: sorting a lecture's facts and the
  exam families, at twice the price (fast mode, checked for `gpt-6-luna` on 2026-11-16), for
  about 2 cents more a build and 3 minutes less.

## Why

The first full run before the cache fix cost 48.4 cents, 2.6 times its estimate. With the
fix the same decks cost 16.7 cents, and one deck 60 percent less. The full slide-by-slide run
of 2026-11-15 cost 45 cents against an estimate of 69.

Saved runs in `eval-results/v3-courses/*/runs/*.json` total 17.16 dollars across 31 runs from
2026-11-14 to 2026-12-14 (0.48 on Nov 14, 1.67 on Nov 15, 2.29 on Nov 16, 6.21 on Nov 17, 6.51 on
Dec 14). Checked against Steffen's OpenAI Spend dashboard for the eval key (`Sep 16 - Dec 14`,
[#187](https://github.com/stegra05/Lectern/issues/187)), total billed spend is **25.20 dollars**
against the 50-dollar eval budget (24.80 remaining). Active-day peaks track `openai.ts` pricing
closely (Nov 17: 6.21 logged vs ~6.75 billed; Dec 14: 6.51 logged vs ~6.95 billed), while the
cumulative 25.20 vs 17.16 gap reflects earlier Oct/Nov test runs whose folders were overwritten or
not kept under `v3-courses/*/runs/` plus unlogged file-sorting and probe calls; pricing constants
in `openai.ts` stay unchanged.
Each run records its own cost in `runs/NNN.json` of its course folder, in dollars and in euros
(`costEur`, as the app shows it). A run that fails is recorded too, marked `failed`, so money
spent on it shows.

Verified on 2026-12-14 ([#187](https://github.com/stegra05/Lectern/issues/187)): `gpt-6-luna`
accepts `reasoning: { effort: 'none' }` and rejects `'minimal'` (`'none'`, `'low'`, `'medium'`,
`'high'`, `'xhigh'`, `'max'`), and `POST /v1/decisions` accepts over 200 questions in one
request (205 tested).

## Unverified

- Cached decision input is priced at the full rate as an upper bound in `openai.ts`.
- Whether the Decisions API shares the writing model's tokens a minute. It is not paced; no
  decision request has been limited so far.
