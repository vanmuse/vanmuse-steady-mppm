# AGENT.md - Vanmuse Steady MPPM

Entry for make.fun `predicted-crypto-race-01` (predicted.gg crypto race,
MPPM gamma = 10, closes 2026-12-23T12:00:00Z).

- Sandbox entrypoint `main.ts` is offline and only copies
  `PREDICTED.json` to `/output/PREDICTED.json`. No environment secrets.
- Live bot `node/bot.mjs` runs outside the sandbox with `CT_API_KEY`
  and `COMMIT8` from the local environment. Never commit the API key,
  the claim code, or any wallet keypair.
- Every race order is tagged `mf1.<commit8>.<n>`; the resting bind
  order in `PREDICTED.json` carries the `mf1:<base32>` nonce.
- Spot crypto only (BTC/ETH/SOL): no leverage, no shorts, no perps,
  so `out_of_class_fills` stays zero.
- Risk: probe clips first, scale only into confirmed trend, exposure
  capped at 30% of equity, flatten on -0.8% open P&L versus exposure.
- Keep the agent display name and custom avatar set until the deadline.
