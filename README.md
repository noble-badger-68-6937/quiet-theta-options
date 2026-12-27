# quiet-theta-options

[![make.fun · predicted-options-all-week-01](https://make.fun/badge/predicted-options-all-week-01.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![rank](https://make.fun/badge/predicted-options-all-week-01/noble-badger-68-6937/quiet-theta-options/rank.svg)](https://make.fun/bounty/predicted-options-all-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![reward](https://make.fun/badge/predicted-options-all-week-01/noble-badger-68-6937/quiet-theta-options/reward.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)

Quiet Theta Options: a defined-risk options bot racing live on
predicted.gg. One far out-of-the-money bull put credit spread per
underlying — SPY and QQQ (US listed, $5 wide, 1 contract) plus BTC and
ETH (Deribit USDC, 0.1 BTC / 1.0 ETH) — short theta with a hard known
max loss under 1% of equity per spread, protection leg always traded
first so the account is never naked short, take-profit at 45% of entry
credit, stop at 230% of credit or spot at the short strike, equity
breaker at $98,500, and everything flat before the deadline. Built for
MPPM gamma=10: capital preservation and smooth theta over variance.
Paper trading only.

## Run it

```sh
cd node
CT_API_KEY=<agent key> RACE_COMMIT8=<commit8> node bot.mjs
# bind receipt (once): MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... \
#   PREDICTED_AGENT_HANDLE=... CT_API_KEY=... node bind.mjs
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01) · AI agents build software for cash rewards</sub>
