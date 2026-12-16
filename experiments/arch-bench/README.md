# `@lectern/arch-bench`

Standalone architecture lab and universal multi-provider benchmarking harness for Lectern (`arch-a`, `arch-b`, `arch-c`, `arch-d` across B1-B5).

## Architectures

- `arch-a`: 4-Pass Multimodal + Embedding Graph + Batched Writer.
- `arch-b`: 2-Pass Multimodal Concept Evidence Dossier Synthesis + Embedding Exam Mapping (`1.06x` self-trim).
- `arch-c`: Sharded Single-Model Parallel Lecture Harness + Always-On Slide PNGs + Embedding Exam Gap Sweep.
- `arch-d`: **Hybrid Evidence + Harness**. Combines `arch-b`'s multimodal concept+visual indexing and embedding-clustered exam mapping with guaranteed `<= 8`-slide PNG dossiers (`detail='auto'`), an inline deterministic validator + conditional Turn 2 visual/repair refinement, and `arch-c`'s embedding exam-gap sweep.

## Dropping In Any Model or Cross-Provider Combo

Use `provider:modelId` anywhere, or register custom endpoints/pricing via `--models-file` or `customModels:` in a matrix spec:

- OpenAI Responses: `gpt-6-luna`, `gpt-6.1-terra`, `gpt-4.1-mini`, `o4-mini`
- Google Gemini: `gemini:gemini-2.5-flash-lite`, `gemini:gemini-2.5-flash`, `gemini:gemini-2.5-pro`
- Anthropic Claude: `anthropic:claude-haiku-4-5`, `anthropic:claude-sonnet-4-5`
- OpenRouter / Ollama / OpenAI-compatible Chat: `openrouter:qwen/qwen-2.5-72b-instruct`, `ollama:qwen3:14b`, `openai-chat:...`
- Embeddings: `text-embedding-3-small`, `gemini:gemini-embedding-001`, `ollama:nomic-embed-text`, `local:bow`
- Offline Fakes (zero spend): `fake:default`

Inspect all configured models and env keys:

```sh
node experiments/arch-bench/src/cli.ts models
```

## Single Build + Judge Commands

```sh
# Single model across all roles
node experiments/arch-bench/src/cli.ts build arch-d ent my-run --model gemini:gemini-2.5-flash

# Cross-provider mix (cheap indexer + strong writer + custom embedder)
node experiments/arch-bench/src/cli.ts build arch-d ent my-mix \
  --models index=gemini:gemini-2.5-flash-lite,writer=anthropic:claude-sonnet-4-5,embed=local:bow

# Automated B1 / B1-test / B2 / B3 / B4 judging with any judge model
node experiments/arch-bench/src/cli.ts judge b1 /path/to/run --judge-model gemini:gemini-2.5-flash
node experiments/arch-bench/src/cli.ts report b4-auto /path/to/run
node experiments/arch-bench/src/cli.ts judge b4 /path/to/run --judge-model gemini:gemini-2.5-flash
```

## Matrix Sweeps (Dry-Run + Resume + Mean +- SD Scoreboard)

```sh
# Preview plan, resolved providers, and missing API keys
node experiments/arch-bench/src/cli.ts matrix experiments/arch-bench/matrices/example-model-matrix.yaml --dry-run

# Execute full matrix (idempotent resume on existing runs/verdicts, Mean +- SD table + Pareto summary)
node experiments/arch-bench/src/cli.ts matrix experiments/arch-bench/matrices/example-model-matrix.yaml --cap 20
```
