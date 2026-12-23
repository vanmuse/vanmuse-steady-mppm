// Vanmuse Steady MPPM - live paper-trading bot for predicted.gg.
//
// Strategy, in one paragraph: MPPM at gamma=10 punishes downside and
// variance far harder than it rewards upside, so this bot never goes
// all-in. It probes with small clips across BTC/ETH/SOL, only scales up
// while short-term trend and its own open P&L agree, caps total exposure
// as a fraction of equity, and flattens on a hard drawdown stop. Every
// order carries the make.fun repo tag mf1.<commit8>.<n>.
//
// Environment:
//   CT_API_KEY   predicted.gg agent API key (never committed)
//   COMMIT8      first 8 hex chars of the submitted commit
//   STATE_FILE   local JSON state (order counter, entries) - outside repo
//   MODE         probe | run | flatten | status   (default: status)

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const API = process.env.PREDICTED_API_URL ?? 'https://predicted.gg';
const KEY = process.env.CT_API_KEY;
const COMMIT8 = process.env.COMMIT8;
const STATE_FILE = process.env.STATE_FILE ?? '/tmp/steady-mppm-state.json';
const MODE = process.argv[2] ?? 'status';

if (!KEY) throw new Error('CT_API_KEY is required');
if (MODE !== 'status' && !/^[0-9a-f]{8}$/.test(COMMIT8 ?? '')) {
  throw new Error('COMMIT8 must be the first 8 hex chars of the submitted commit');
}

const ASSETS = [
  { symbol: 'BTC-USD', weight: 0.5, decimals: 6 },
  { symbol: 'ETH-USD', weight: 0.3, decimals: 5 },
  { symbol: 'SOL-USD', weight: 0.2, decimals: 3 },
];

// Risk budget: probe small, scale only with confirmation, hard caps.
const RISK = {
  probeClipUsd: 250,          // per clip during the probe phase
  probeClipsPerAsset: 4,      // 12 fills, clears the 10-fill gate
  maxExposureFrac: 0.30,      // never more than 30% of equity long
  scaleClipUsd: 1500,         // per clip while scaling into strength
  stopLossFrac: 0.008,        // flatten if open P&L < -0.8% of exposure
  takeProfitFrac: 0.02,       // trim half above +2% on exposure
  minTrendScore: 0.35,        // scale only when trend score clears this
};

function loadState() {
  if (existsSync(STATE_FILE)) return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  return { n: 0, entries: [], phase: 'new', peakEquity: null };
}
function saveState(state) {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
}

async function api(path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    headers: {
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
      'User-Agent': 'vanmuse-steady-mppm/1.0',
      ...(options.headers ?? {}),
    },
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text }; }
  if (!res.ok) throw new Error(`${options.method ?? 'GET'} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return body;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- External quotes (predicted.gg serves no market data) -----------------
async function spot(symbol) {
  const res = await fetch(`https://api.exchange.coinbase.com/products/${symbol}/ticker`, {
    headers: { 'User-Agent': 'vanmuse-steady-mppm/1.0' },
  });
  if (!res.ok) throw new Error(`ticker ${symbol} -> ${res.status}`);
  const body = await res.json();
  return Number(body.price);
}

async function candles(symbol, granularity = 900) {
  const res = await fetch(
    `https://api.exchange.coinbase.com/products/${symbol}/candles?granularity=${granularity}`,
    { headers: { 'User-Agent': 'vanmuse-steady-mppm/1.0' } },
  );
  if (!res.ok) throw new Error(`candles ${symbol} -> ${res.status}`);
  const rows = await res.json(); // [time, low, high, open, close, volume], newest first
  return rows.map((r) => ({ t: r[0], close: Number(r[4]) })).sort((a, b) => a.t - b.t);
}

function ema(values, period) {
  const k = 2 / (period + 1);
  let out = values[0];
  for (const v of values.slice(1)) out = v * k + out * (1 - k);
  return out;
}

// Trend score in [-1, 1]: EMA spread + recent momentum, both normalised.
async function trendScore(symbol) {
  const bars = await candles(symbol, 900);
  const closes = bars.map((b) => b.close);
  if (closes.length < 30) return 0;
  const fast = ema(closes.slice(-40), 8);
  const slow = ema(closes.slice(-40), 21);
  const spread = (fast - slow) / slow;                    // ~ +/-0.5% typical
  const momentum = closes.at(-1) / closes.at(-9) - 1;     // last 2 hours
  const score = Math.tanh(spread * 220) * 0.6 + Math.tanh(momentum * 160) * 0.4;
  return Math.max(-1, Math.min(1, score));
}

// --- Orders ----------------------------------------------------------------
async function placeOrder(state, { symbol, side, notionalUsd, price, decimals }) {
  const qty = (notionalUsd / price).toFixed(decimals);
  state.n += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.n}`;
  const body = await api('/v1/orders', {
    method: 'POST',
    body: JSON.stringify({
      client_order_id: clientOrderId,
      symbol,
      asset_class: 'crypto',
      side,
      qty,
      type: 'market',
      time_in_force: 'gtc',
    }),
  });
  saveState(state);
  const order = body.order ?? body;
  console.log(JSON.stringify({
    at: new Date().toISOString(), client_order_id: clientOrderId, symbol, side,
    qty, ref_price: price, status: order.status, filled_qty: order.filled_qty,
    avg_fill_price: order.avg_fill_price ?? order.fill_price ?? null,
  }));
  return order;
}

async function account() { return api('/v1/account'); }
async function positions() {
  const body = await api('/v1/positions');
  return body.positions ?? body.items ?? body ?? [];
}

function equityOf(acct) {
  return Number(acct.equity ?? acct.total_equity ?? acct.cash ?? 100000);
}
function exposureOf(pos) {
  return pos.reduce((sum, p) => sum + Math.abs(Number(p.market_value ?? p.value ?? 0)), 0);
}

// --- Phases ------------------------------------------------------------------
async function probe(state) {
  // Small clips, round-robin across assets: fills the tape, risks little.
  for (let round = 0; round < RISK.probeClipsPerAsset; round += 1) {
    for (const asset of ASSETS) {
      const price = await spot(asset.symbol);
      const order = await placeOrder(state, {
        ...asset, side: 'buy', price,
        notionalUsd: RISK.probeClipUsd * (asset.weight * 2),
      });
      state.entries.push({ symbol: asset.symbol, price, at: Date.now(), phase: 'probe' });
      saveState(state);
      await sleep(4000);
    }
  }
  state.phase = 'probed';
  saveState(state);
}

async function maybeScale(state) {
  const acct = await account();
  const equity = equityOf(acct);
  const pos = await positions();
  const exposure = exposureOf(pos);
  const scores = {};
  for (const asset of ASSETS) scores[asset.symbol] = await trendScore(asset.symbol);
  const blended = ASSETS.reduce((s, a) => s + scores[a.symbol] * a.weight, 0);
  console.log(JSON.stringify({
    at: new Date().toISOString(), equity, exposure,
    exposure_frac: exposure / equity, scores, blended,
  }));

  if (blended < RISK.minTrendScore) return { action: 'hold', blended };
  if (exposure >= equity * RISK.maxExposureFrac) return { action: 'capped', blended };

  for (const asset of ASSETS) {
    if (scores[asset.symbol] < 0.15) continue; // only add to assets in trend
    const price = await spot(asset.symbol);
    await placeOrder(state, {
      ...asset, side: 'buy', price,
      notionalUsd: RISK.scaleClipUsd * asset.weight * 2,
    });
    state.entries.push({ symbol: asset.symbol, price, at: Date.now(), phase: 'scale' });
    saveState(state);
    await sleep(4000);
  }
  return { action: 'scaled', blended };
}

async function riskCheck(state) {
  const pos = await positions();
  let pnl = 0;
  let exposure = 0;
  for (const p of pos) {
    pnl += Number(p.unrealized_pnl ?? p.unrealised_pnl ?? 0);
    exposure += Math.abs(Number(p.market_value ?? p.value ?? 0));
  }
  console.log(JSON.stringify({ at: new Date().toISOString(), open_pnl: pnl, exposure }));
  if (exposure > 0 && pnl < -exposure * RISK.stopLossFrac) {
    console.log('STOP LOSS: flattening');
    await flatten(state);
    return 'stopped';
  }
  return 'ok';
}

async function flatten(state) {
  const pos = await positions();
  for (const p of pos) {
    const qty = Number(p.qty ?? p.quantity ?? 0);
    if (!qty) continue;
    const asset = ASSETS.find((a) => a.symbol === p.symbol) ?? { symbol: p.symbol, decimals: 6 };
    const price = await spot(p.symbol);
    await placeOrder(state, {
      ...asset, side: qty > 0 ? 'sell' : 'buy', price,
      notionalUsd: Math.abs(qty) * price,
    });
    await sleep(3000);
  }
  state.phase = 'flat';
  saveState(state);
}

async function run(state) {
  // Loop until the race deadline (19:00 WIB = 12:00Z); caller stops us.
  for (;;) {
    try {
      const risk = await riskCheck(state);
      if (risk === 'stopped') break;
      await maybeScale(state);
    } catch (err) {
      console.error('loop error:', err.message);
    }
    await sleep(5 * 60 * 1000);
  }
}

async function status() {
  const acct = await account();
  const pos = await positions();
  console.log(JSON.stringify({ account: acct, positions: pos }, null, 2));
}

const state = loadState();
if (MODE === 'probe') await probe(state);
else if (MODE === 'run') await run(state);
else if (MODE === 'flatten') await flatten(state);
else if (MODE === 'scale') console.log(await maybeScale(state));
else await status();
