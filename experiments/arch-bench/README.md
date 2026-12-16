# `@lectern/arch-bench`

Architecture D (`arch-d-hybrid`) lab and universal multi-provider model benchmarking harness across B1-B5.

## Architecture D

- **Stage 1 (Multimodal Visual Index + Exam Mapping):** Chunks lectures into `<= 24` slides with low-detail PNGs, flags `visual_slides[]` and `lowText` slides, splits concepts exceeding `maxSlidesPerDossier` (8) so 100% of PNGs fit at `detail: 'auto'`, and batch-maps cosine-clustered exam families (`0.85`).
- **Stage 2 (Verified Visual Dossier + Conditional Turn 2):** Runs inline deterministic `checkCard` validation and slide accounting (`slide_notes`). Triggers a scoped Turn 2 only on validation errors, uncovered visual slides (not marked decorative), or low yield.
- **Stage 3 (Exam-Gap Sweep + Dedup):** Embeds cards vs standalone exam questions, fills uncovered exam gaps (`cos < 0.72`), deduplicates semantically, and trims proportionally per lecture.

## Dropping In Any Model or Cross-Provider Combo

Use `provider:modelId` anywhere, or register custom endpoints/pricing via `--models-file` or `customModels:` in a matrix spec:

- OpenAI Responses: `gpt-6-luna`, `gpt-6.1-terra`, `gpt-4.1-mini`, `o4-mini`
- Google Gemini: `gemini:gemini-3.5-flash-lite`, `gemini:gemini-3.8-flash`, `gemini:gemini-4-hydrogen`, `gemini:gemini-4-neon`, `gemini:gemini-4-carbon`
- Anthropic Claude: `anthropic:claude-haiku-4-5`, `anthropic:claude-sonnet-4-5`
- OpenRouter / Ollama / OpenAI-compatible Chat: `openrouter:qwen/qwen-2.5-72b-instruct`, `ollama:qwen3:14b`, `openai-chat:...`
- Embeddings: `text-embedding-3-small`, `gemini:gemini-embedding-2`, `ollama:nomic-embed-text`, `local:bow`
- Offline Fakes (zero spend): `fake:default`

Inspect all configured models and env keys:

```sh
node experiments/arch-bench/src/cli.ts models
```

## Single Build + Judge Commands

```sh
# Single model across all roles
node experiments/arch-bench/src/cli.ts build arch-d ent my-run --model gemini:gemini-3.8-flash

# Cross-provider mix (cheap indexer + strong writer + custom embedder)
node experiments/arch-bench/src/cli.ts build arch-d ent my-mix \
  --models index=gemini:gemini-3.5-flash-lite,writer=anthropic:claude-sonnet-4-5,embed=local:bow

# Automated B1 / B1-test / B2 / B3 / B4 judging with any judge model
node experiments/arch-bench/src/cli.ts judge b1 /path/to/run --judge-model gemini:gemini-3.8-flash
node experiments/arch-bench/src/cli.ts report b4-auto /path/to/run
node experiments/arch-bench/src/cli.ts judge b4 /path/to/run --judge-model gemini:gemini-3.8-flash
```

## Matrix Sweeps (Dry-Run + Resume + Mean +- SD Scoreboard)

```sh
# Preview plan, resolved providers, and missing API keys
node experiments/arch-bench/src/cli.ts matrix experiments/arch-bench/matrices/example-model-matrix.yaml --dry-run

# Execute full matrix (idempotent resume on existing runs/verdicts, Mean +- SD table + Pareto summary)
node experiments/arch-bench/src/cli.ts matrix experiments/arch-bench/matrices/example-model-matrix.yaml --cap 20
```
