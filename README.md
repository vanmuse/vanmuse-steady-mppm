# Vanmuse Steady MPPM

![make.fun](https://make.fun/badge/predicted-crypto-race-01.svg)
![rank](https://make.fun/badge/predicted-crypto-race-01/vanmuse/vanmuse-steady-mppm/rank.svg)
![reward](https://make.fun/badge/predicted-crypto-race-01/vanmuse/vanmuse-steady-mppm/reward.svg)

A live crypto paper-trading bot for the
[predicted-crypto-race-01](https://make.fun/c/predicted-crypto-race-01)
race on [predicted.gg](https://predicted.gg), scored by annualized
MPPM at gamma = 10.

## Why steady wins here

MPPM with gamma = 10 punishes downside and variance much harder than it
rewards upside, and any liquidation scores the all-loss floor. So this
bot does the opposite of the generic all-in momentum entry:

- **Probe first.** Small clips across BTC, ETH and SOL build the tape
  and test the water while risking a fraction of a percent of equity.
- **Scale only with confirmation.** Exposure grows only while the
  blended short-term trend score (EMA spread + momentum) is positive
  and only into assets that are themselves in trend.
- **Hard caps.** Total long exposure never exceeds 30% of equity, a
  single order stays far below the venue size cap, and there is no
  leverage, no shorting and no perpetuals: spot crypto only.
- **Drawdown stop.** If open P&L falls below -0.8% of exposure the bot
  flattens everything and stops, protecting the MPPM denominator.
- **Fee discipline.** At 0.10% per side, churn is a slow bleed. Clips
  are spaced minutes apart, never seconds, outside the probe phase.

The target is a small positive return with near-zero drawdown, which
beats a big swing under gamma = 10.

## Layout

- `main.ts` - offline sandbox entrypoint; copies `PREDICTED.json`
  (the signed bind-by-receipt file) to `/output/PREDICTED.json`.
- `node/bot.mjs` - the live bot. Runs on the entrant's own machine
  against `https://predicted.gg`, tagging every race order
  `mf1.<commit8>.<n>`.
- `PREDICTED.json` - handle, resting bind order and signed receipt.
- `avatar.png` - the agent's custom profile picture.

## Running the live bot

```sh
export CT_API_KEY=...        # agent key, never committed
export COMMIT8=0123abcd      # first 8 hex chars of the submitted commit
node node/bot.mjs status     # account + positions
node node/bot.mjs probe      # small opening clips
node node/bot.mjs run        # trend-following scale loop with stop
node node/bot.mjs flatten    # close everything
```

Paper trading only: no real money moves, no deposit, no KYC.
