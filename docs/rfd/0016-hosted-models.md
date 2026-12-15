# RFD 16 · Hosted models and student accounts

|           |                                                                                  |
| --------- | -------------------------------------------------------------------------------- |
| **State** | decided                                                                          |
| **Date**  | 2026-12-15                                                                       |
| **Code**  | `packages/proxy/`, `packages/engine/src/adapters/openai.ts`, `packages/app/src/main/settings.ts` |

> **In one breath.** Students sign in with their email and a pilot invite code, and the desktop app sends model calls through a thin Cloudflare proxy that holds the OpenAI key and meters each student in credits.

## Decision

- **Thin proxy on Cloudflare Workers Paid, D1, and Email Sending.** The engine stays inside the Electron app and every course folder stays on the student's machine ([RFD 3](0003-engine-boundary-folder.md)). A Worker at `https://api.lectern.stegra05.com` backed by an EU (`weur`) D1 SQLite database authenticates the student, enforces credit limits, forwards only `/v1/responses`, `/v1/decisions`, and `/v1/files`, and records usage metadata.
- **Email OTP with Better Auth and a pilot invite gate.** Authentication runs via Better Auth (`emailOTP` + `bearer` plugins) inside `packages/proxy`. New accounts require a one-time or limited-use pilot invite code (`PILOT_INVITE_REQUIRED=true`); returning students sign in with their email and a 6-digit code without re-entering an invite. The app seals the returned Bearer session token with Electron `safeStorage`.
- **Hosted-only in the desktop app.** The bring-your-own-key flow and `openai.key` storage are removed from `packages/app` so every student follows one path. The engine CLI and eval scripts keep `OPENAI_API_KEY` directly ([RFD 6](0006-money.md)).
- **Abstract credits instead of raw API dollars.** `1 credit = €0.01` of model cost (`90` credits per USD at `EUR_PER_USD = 0.9`). Balances and per-call settlements are stored as integer microcredits (`1 credit = 1,000,000 microcredits`) to avoid rounding drift. Pilot accounts start with `500` credits (€5.00 of token cost) under a `$30` hard spend cap on a dedicated OpenAI project.
- **RFD 6 caps mapped onto credits.** Before a build starts, the app checks `estimate.credits <= creditsRemaining` and bounds the engine's `capUsd` to `min(est.capUsd, remainingUsd)`. On the proxy, each `/v1/responses` or `/v1/decisions` request atomically reserves expected credits before forwarding and settles real usage from OpenAI's response; an exhausted or suspended account is refused with HTTP `402` or `403`.
- **Privacy and minimal retention.**
  - **Stored in D1:** account email, session tokens, credit balance, pilot invite reference, and per-call usage metadata (`endpoint`, `model`, token counts, service tier, cost in USD and microcredits, HTTP status, timestamp).
  - **Never stored or logged:** slide text, slide images, past exam PDFs, prompts, model replies, or client IP addresses (IP headers are stripped before Better Auth creates a session).
  - **OpenAI retention:** `/v1/responses` forces `store: false`, and `/v1/files` clamps `expires_after` to `3600` seconds (1 hour, down from 24 hours).
  - **Retention limits and deletion:** usage event rows are purged after 90 days by a daily scheduled Worker job (`0 3 * * *`). Students can delete their account immediately inside Settings (cascading user, session, credit, and usage rows, plus verification tokens) or by emailing `steffen.grabert@tum.de`.
  - The privacy notice at `https://lectern.stegra05.com/privacy/` is linked from First Run and Settings.

## Why

Students in lecture courses cannot be asked to create an OpenAI billing account and paste API keys. Keeping the engine in Electron preserves local course folders and zero-latency editing while shrinking the server to a stateless proxy plus SQLite ledger on Cloudflare's EU region ($5/month Workers Paid, zero server maintenance, 3,000 transactional emails/month included). Real Better Auth email accounts plus a toggleable pilot invite gate carry directly into `v3.5` checkout without throwing away pilot accounts or tokens, while abstract credits decouple student-facing pricing from wholesale token rates before `v3.5`.

## Given up

- **Server-side engine.** Moving PDF rendering and card generation onto the server would raise memory, storage, and GDPR exposure for slide uploads without changing card quality.
- **Bring-your-own-key in the desktop app.** Keeping two auth paths in the app adds UI, settings, and failure complexity for an audience that does not hold API keys; power users can still use the engine CLI with `OPENAI_API_KEY`.
- **Cloudflare Workers Free + external auth SaaS.** Free Workers cap CPU at 10 ms per request (risky for multi-MB `/v1/decisions` payloads and auth crypto), and external US-hosted auth services split user data out of the EU.

## Open

- Pilot implementation and closed rollout: [#200](https://github.com/stegra05/lectern/issues/200), [#201](https://github.com/stegra05/lectern/issues/201), [#202](https://github.com/stegra05/lectern/issues/202), [#204](https://github.com/stegra05/lectern/issues/204).
