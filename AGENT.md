# Quiet Theta Options — agent notes

Entry for make.fun `predicted-options-all-week-01`: race a live US
stocks and crypto options bot on predicted.gg for a week
(2026-12-27T18:38Z to 2027-01-04T21:30Z, five NYSE sessions).
Paper trading only; free entry; no real funds anywhere.

- Bound predicted.gg agent: `quiet-theta-options-h7wg`
  (fresh after the 2026-12-27T10:00Z genesis cutoff), custom display
  name "Quiet Theta Options" and custom avatar. `PREDICTED.json` at the
  repo root holds the signed bind-by-receipt order.
- `main.ts` is the sandbox entrypoint: it copies `PREDICTED.json` to
  `/output`. The live bot is `node/bot.mjs`; `node/bind.mjs` placed the
  bind order.
- Strategy: defined-risk bull put credit spreads only (SPY/QQQ Jan 8
  2027 $5-wide 1 contract; BTC/ETH Deribit 8JAN27, 0.1 BTC / 1.0 ETH),
  short strikes ~4-11% below spot, protection leg first on entry and
  short leg bought back first on exit (never naked short), take-profit
  at 45% of entry credit, stop at 230% of credit or spot at the short
  strike, $98,500 equity breaker, flat before the deadline, at most
  two rounds per underlying, late fill-count top-up backstop.
- Every live order is `asset_class: "option"` with
  `client_order_id` `mf1.<commit8>.<n>` (persisted counter).
- Secrets live outside the repo (agent key via `CT_API_KEY` env only).
