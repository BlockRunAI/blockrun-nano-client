# Changelog

## 0.9.0

Fixes the findings of #18: the SDK signed to any `payTo` a server quoted, had no spend ceiling unless you set one, and a failed signed request left nothing to reconcile with. Breaking changes are marked **(breaking)**; see "Migrating from 0.8" in the README.

### Payment safety
- **(breaking)** `payTo` is pinned. A quote is signed only when its `payTo` is in `allowedPayTo`, which defaults to the addresses nano.blockrun.ai quotes for your chain (`NANO_PAY_TO_ADDRESSES`): BlockRun's treasury `0xe9030014F5DAe217d0A152f02A043567b16c1aBf` and, for the `/api/v1/pm/*` routes, Predexon's wallet `0x6E007731870EDe419CfB31889Cd5C4493CEcb04c`, on all 11 chains. Any other address is refused before signing with `code: "pay_to_not_allowed"`. Base and testnet chains have no default; pass `allowedPayTo` there and for a self-hosted gateway. There is no "allow any" setting.
- **(breaking)** `maxPaymentPerCall` defaults to 500 USDC (`DEFAULT_MAX_PAYMENT_PER_CALL`); it used to be off. The most expensive call nano serves is $216 (a 24h H100 Modal sandbox), then about $57.27 (a full-context `gpt-5.4-pro` chat), so no legitimate call is refused. Raise it, or pass `null` to turn it off.
- New `maxTotalSpend`: refuse to sign once everything this client has signed would exceed a USDC total. It counts failed signed requests and uncharged async jobs, holds under concurrent calls, and is released when a lifecycle hook aborts signing. `client.authorizedTotal` shows the running total.
- `NanoPaymentRejectedError` has a `code` (`pay_to_not_allowed`, `amount_over_cap`, `total_over_cap`, `verifying_contract`, `invalid_pay_to`, `invalid_amount`, `no_matching_option`) plus `payTo`, `amount` and `limit` when they apply.
- A quote `amount` must be a plain decimal integer. `BigInt()` also accepted hex (`"0x10"`) and padded strings.
- `NanoRequestError.payment`: when a signed request fails, the error carries what was signed (`paymentHeader`, `nonce`, `amount`, `payTo`, `network`, `validBefore`) and the Circle transfer id when the server sent a `PAYMENT-RESPONSE`. Before this, a lost response left nothing to reconcile with, and the advice to call `getPaymentStatus()` had no id to pass it.
- README: "a dropped connection cannot double-charge you" now says what it means (the SDK never re-sends a signed request; a retry by hand signs a new payment). Reported in #18.

## 0.8.0

Synced `NanoClient` with the live nano.blockrun.ai API and hardened the payment path. Breaking changes are marked **(breaking)**; see "Migrating from 0.7" in the README.

### Payment safety
- The x402 flow now runs in the SDK (signing still uses Circle's `BatchEvmScheme`). Before signing, quotes are checked: right chain, Circle's real `GatewayWallet` as `verifyingContract`, valid non-zero `payTo`, integer `amount`.
- New `maxPaymentPerCall` option: refuse to sign any quote above a USDC cap.
- Retries cover only the unpaid quote request. A signed request is never retried, which removes a double-charge path on 502/503/connection resets.
- New `NanoRequestError` (`status`, `body`, `paymentSigned`) and `NanoPaymentRejectedError`. Server error messages are surfaced instead of "Request failed with status 400".
- `client.paymentScheme` exposes the Circle `BatchEvmScheme` used for signing; lifecycle hooks registered there (e.g. `onBeforePaymentCreation`) run for every NanoClient payment. **(breaking)** hooks registered on `client.gateway` no longer apply to NanoClient calls, and `client.gateway.pay()` bypasses the pre-sign checks.
- Config is validated: `maxPaymentPerCall` must be a non-negative amount with at most 6 decimals (`"0"` = free-only), `maxRetries` a non-negative integer.
- Malformed 402 quotes and non-JSON responses raise `NanoRequestError`. A paid response with an unparseable body is still counted in spend and flagged `paymentSigned`.
- `call()` rejects `stream: true`.
- New `timeoutMs` option (default 300s). Requests use `redirect: "error"`, so a signed header is never forwarded to another origin.

### API sync
- **(breaking)** `videos.generate()` returns a job; `videos.wait(job)` / `videos.status(job)` replay the submit-time authorization, as the server requires. Spend is recorded once, on the poll that settles; repeat polls of a finished job are not counted again. A `baseUrl` with a path prefix is preserved when polling.
- Slow image models (HTTP 202) return a job: `isNanoAsyncJob(r.data)`, then `images.wait(job)` / `images.status(job)`. Every 202 receipt reports `amount: 0n` (authorized, not charged).
- Transfer ids are also read from `X-Payment-Response` (pm, exa and Solana RPC routes).
- **(breaking)** `audio.tts()` / new `audio.speech()` call `/api/v1/audio/speech` (previously the music endpoint). Added `audio.soundEffects()`. Removed `audio.generate()`.
- `duration` → `duration_seconds` for video and music; the old name is mapped. Previously it was ignored and billed at the model default (e.g. a 1s Grok video was billed as 8s).
- **(breaking)** Removed `smartChat()` (nano has no smart routing) and the `x.*` / `price.price` / `price.history` helpers (not served by nano). `price.pm()` → `client.pm()`.
- `pm()` now works: those routes put the 402 quote in the body, which the SDK reads when the header is absent.
- Chat messages accept multimodal content parts for vision models.
- `getPaymentStatus()` uses Circle's testnet API for testnet chains and returns `unknown` for an empty id instead of a bogus `pending`.
- `PaymentReceipt.transaction` is documented as Circle's transfer UUID; `network` was added.

### Models and docs
- README / BUYER-GUIDE model references refreshed against the live catalog (89 models): the four current free NVIDIA models, featured flagships (GPT-6 Astra, GPT-5.6, Claude Opus 4.8, Gemini 3.8 Flash, Grok 4.6, Kimi K3, GLM-5.3, ...), current image / video / music / speech models.
- Example defaults moved to `openai/gpt-5.6-luna`.

### Packaging
- `@circle-fin/x402-batching` ^3.5.0 (adds Arc mainnet).
- Added the Apache-2.0 `LICENSE` file that `package.json` already declared.
- Added CI (build + tests on Node 20 and 22).
