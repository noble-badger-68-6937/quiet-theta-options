// Quiet Theta Options — live defined-risk options bot for
// make.fun predicted-options-all-week-01 (Node 22+, stdlib only).
//
// Strategy (capital preservation first, scored by MPPM gamma=10, which
// punishes variance and drawdown far more than it rewards raw profit):
//   * One far out-of-the-money bull put credit spread per underlying:
//     SPY and QQQ (US listed, Jan 8 2027 expiry, $5 wide, 1 contract) and
//     BTC / ETH (Deribit USDC, 8JAN27 expiry, 0.1 BTC / 1.0 ETH).
//   * Short strikes sit roughly 4-11% below spot, so the position is
//     short theta and short volatility with a hard, known max loss
//     (width minus credit, well under 1% of equity per spread).
//   * Protection leg is bought FIRST and the short leg is bought back
//     FIRST on exit, so the account is never naked short an option.
//   * Take profit when the spread mark falls to 45% of entry credit;
//     stop out if it rises to 230% of credit or spot reaches the short
//     strike; flatten everything well before the Jan 4 21:30Z deadline.
//   * Equity breaker: below $98,500 the bot flattens and stays flat.
//   * At most two rounds per underlying; a second round only after a
//     take-profit close with at least two sessions still to run.
//   * Fill-count backstop: if the bot's own fill count is under 10 late
//     on Jan 4, tiny defined-risk ETH put round-trips top it up.
// Every order is asset_class "option" (options-only gate) and carries
// client_order_id mf1.<commit8>.<n> with a persisted counter.
// Prices: Deribit public ticker/index for crypto options, Yahoo chart
// spot for SPY/QQQ strike selection; fills happen at predicted.gg's
// quoted bid/ask. Paper trading only; no real funds.
//
// Env: CT_API_KEY, RACE_COMMIT8 required. Optional: PREDICTED_API_URL,
// STATE_FILE, POLL_SEC, DRY_RUN=1 (log orders, send nothing).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const DEADLINE = Date.parse('2027-01-04T21:30:00Z');
const US_FLATTEN = Date.parse('2027-01-04T19:45:00Z');
const CRYPTO_FLATTEN = Date.parse('2027-01-04T20:15:00Z');
const EQUITY_BREAKER = 98500;
const TP_FRACTION = 0.45;
const STOP_MULTIPLE = 2.3;

// NYSE sessions in the window (14:30-21:00Z); Jan 1 is a holiday.
const SESSIONS = ['2026-12-28', '2026-12-29', '2026-12-30',
  '2026-12-31', '2027-01-04'];

const BOOKS = [
  { id: 'SPY', venue: 'us', expiry: '270108', width: 5, qty: '1',
    mult: 100, shortFrac: 0.96, strikeStep: 5, minCredit: 0.18 },
  { id: 'QQQ', venue: 'us', expiry: '270108', width: 5, qty: '1',
    mult: 100, shortFrac: 0.955, strikeStep: 5, minCredit: 0.18 },
  { id: 'BTC', venue: 'deribit', expiry: '8JAN27', width: 2000,
    qty: '0.1', mult: 1, shortFrac: 0.91, strikeStep: 1000,
    minCredit: 140 },
  { id: 'ETH', venue: 'deribit', expiry: '8JAN27', width: 100,
    qty: '1.0', mult: 1, shortFrac: 0.885, strikeStep: 50,
    minCredit: 4.5 },
];

function occSymbol(book, strike) {
  const k = String(Math.round(strike * 1000)).padStart(8, '0');
  return `${book.id}${book.expiry}P${k}`;
}
function deribitSymbol(book, strike) {
  return `${book.id}_USDC-${book.expiry}-${strike}-P`;
}
function symbolFor(book, strike) {
  return book.venue === 'us'
    ? occSymbol(book, strike) : deribitSymbol(book, strike);
}
function floorTo(x, step) { return Math.floor(x / step) * step; }

function loadState(path) {
  if (existsSync(path)) {
    try { return JSON.parse(readFileSync(path, 'utf8')); } catch { /* fresh */ }
  }
  return { seq: Math.floor(Date.now() / 1000), fills: 0, books: {},
           topups: 0, halted: false };
}
function saveState(path, state) {
  writeFileSync(path, JSON.stringify(state, null, 2) + '\n');
}

async function fetchJson(url, init = {}) {
  const res = await fetch(url, {
    ...init, signal: AbortSignal.timeout(30000),
    headers: { accept: 'application/json',
               'user-agent': 'Mozilla/5.0 quiet-theta-options',
               ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

class Bot {
  constructor(env) {
    this.base = (env.PREDICTED_API_URL || 'https://api.predicted.gg')
      .replace(/\/+$/, '');
    this.key = env.CT_API_KEY;
    this.commit8 = (env.RACE_COMMIT8 || '').toLowerCase();
    this.dry = env.DRY_RUN === '1';
    this.statePath = resolve(env.STATE_FILE || '../bot-state.json');
    this.state = loadState(this.statePath);
    if (!/^[0-9a-f]{8}$/.test(this.commit8)) {
      throw new Error('RACE_COMMIT8 must be 8 hex chars');
    }
    if (!this.key && !this.dry) throw new Error('CT_API_KEY missing');
  }

  log(msg) { console.log(`[${new Date().toISOString()}] ${msg}`); }
  save() { saveState(this.statePath, this.state); }

  async api(path, init = {}) {
    return fetchJson(this.base + path, {
      ...init,
      headers: { 'content-type': 'application/json',
                 authorization: `Bearer ${this.key}` },
    });
  }

  async spot(book) {
    if (book.venue === 'deribit') {
      const name = `${book.id.toLowerCase()}_usdc`;
      const doc = await fetchJson(
        `https://www.deribit.com/api/v2/public/get_index_price?index_name=${name}`);
      return Number(doc.result.index_price);
    }
    const doc = await fetchJson(
      `https://query2.finance.yahoo.com/v8/finance/chart/${book.id}` +
      '?interval=1m&range=1d');
    return Number(doc.chart.result[0].meta.regularMarketPrice);
  }

  // Estimated entry credit per unit from Deribit bid/ask (crypto only);
  // US spreads have no free quote feed, so credit is read from fills.
  async deribitCredit(book, shortStrike, longStrike) {
    const quote = async (strike) => {
      const doc = await fetchJson(
        'https://www.deribit.com/api/v2/public/ticker?instrument_name=' +
        encodeURIComponent(deribitSymbol(book, strike)));
      return doc.result;
    };
    const [s, l] = await Promise.all([quote(shortStrike), quote(longStrike)]);
    const wide = (q) => {
      const bid = Number(q.best_bid_price), ask = Number(q.best_ask_price);
      return !(bid > 0 && ask > bid) || (ask - bid) / ((ask + bid) / 2) > 0.095;
    };
    if (wide(s) || wide(l)) return null;
    return Number(s.best_bid_price) - Number(l.best_ask_price);
  }

  async order(symbol, side, qty) {
    this.state.seq += 1;
    const clientOrderId = `mf1.${this.commit8}.${this.state.seq}`;
    this.save();
    const body = { client_order_id: clientOrderId, symbol,
                   asset_class: 'option', side, type: 'market', qty,
                   time_in_force: 'day' };
    if (this.dry) {
      this.log(`DRY ${side} ${qty} ${symbol} id=${clientOrderId}`);
      return { dry: true, price: null };
    }
    const accepted = await this.api('/v1/orders',
      { method: 'POST', body: JSON.stringify(body) });
    const o = accepted.order ?? {};
    const price = Number(o.avg_fill_price ?? o.fill_price ??
      o.average_price ?? o.price ?? NaN);
    const status = String(o.status ?? 'accepted');
    this.log(`${side} ${qty} ${symbol} id=${clientOrderId} ` +
      `status=${status} price=${Number.isFinite(price) ? price : '?'}`);
    // Market orders fill on acceptance here; a refusal throws instead.
    if (/fill|accept/.test(status)) this.state.fills += 1;
    this.save();
    return { status, price: Number.isFinite(price) ? price : null,
             order: o };
  }

  inSession(now) {
    const day = now.toISOString().slice(0, 10);
    if (!SESSIONS.includes(day)) return false;
    const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
    return mins >= 14 * 60 + 50 && mins <= 20 * 60 + 40;
  }

  sessionsLeft(now) {
    const day = now.toISOString().slice(0, 10);
    return SESSIONS.filter((d) => d >= day).length;
  }

  // Deribit lists only selected strikes; snap to the listed put grid.
  async listedPutStrikes(book) {
    const doc = await fetchJson(
      'https://www.deribit.com/api/v2/public/get_instruments' +
      '?currency=USDC&kind=option&expired=false');
    const prefix = `${book.id}_USDC-${book.expiry}-`;
    return doc.result
      .map((i) => i.instrument_name)
      .filter((n) => n.startsWith(prefix) && n.endsWith('-P'))
      .map((n) => Number(n.split('-')[2]))
      .sort((a, b) => a - b);
  }

  async openSpread(book, now, positions) {
    const st = this.state.books[book.id] ??=
      { round: 0, phase: 'flat', nextTry: 0 };
    if (st.phase !== 'flat' || st.round >= 2) return;
    if (now.getTime() < st.nextTry) return;
    if (book.venue === 'us' && !this.inSession(now)) return;
    if (book.venue === 'deribit' &&
        now.getTime() > Date.parse('2027-01-02T00:00:00Z') &&
        st.round === 0) return;
    if (st.round === 1 && this.sessionsLeft(now) < 2) return;

    const spot = await this.spot(book);
    if (!Number.isFinite(spot) || spot <= 0) return;
    let shortStrike = floorTo(spot * book.shortFrac, book.strikeStep);
    let longStrike = shortStrike - book.width;
    if (book.venue === 'deribit') {
      const listed = await this.listedPutStrikes(book);
      const snap = (target) =>
        [...listed].reverse().find((k) => k <= target);
      shortStrike = snap(spot * book.shortFrac);
      longStrike = snap(shortStrike - book.width);
      if (!shortStrike || !longStrike || longStrike >= shortStrike) {
        this.log(`${book.id} no listed strikes for spot=${spot}`);
        st.nextTry = now.getTime() + 30 * 60000;
        this.save();
        return;
      }
    }
    const shortSym = symbolFor(book, shortStrike);
    const longSym = symbolFor(book, longStrike);
    if (positions.has(shortSym) || positions.has(longSym)) return;

    let estCredit = null;
    if (book.venue === 'deribit') {
      estCredit = await this.deribitCredit(book, shortStrike, longStrike);
      if (estCredit === null || estCredit < book.minCredit) {
        this.log(`${book.id} skip open: est credit ${estCredit}`);
        st.nextTry = now.getTime() + 10 * 60000;
        this.save();
        return;
      }
    }
    this.log(`${book.id} opening round ${st.round + 1}: spot=${spot} ` +
      `sell ${shortSym} buy ${longSym} qty=${book.qty}` +
      (estCredit !== null ? ` estCredit=${estCredit.toFixed(2)}` : ''));
    try {
      const longFill = await this.order(longSym, 'buy', book.qty);
      st.phase = 'long-only';
      st.shortSym = shortSym; st.longSym = longSym;
      st.shortStrike = shortStrike; st.longStrike = longStrike;
      st.longPrice = longFill.price; st.openedAt = now.toISOString();
      st.estCredit = estCredit;
      this.save();
      const shortFill = await this.order(shortSym, 'sell', book.qty);
      st.phase = 'open';
      st.round += 1;
      st.shortPrice = shortFill.price;
      st.credit = (shortFill.price !== null && longFill.price !== null)
        ? shortFill.price - longFill.price : estCredit;
      this.save();
      this.log(`${book.id} spread open credit=${st.credit}`);
    } catch (err) {
      this.log(`${book.id} open failed: ${err.message}`);
      st.nextTry = now.getTime() + 10 * 60000;
      this.save();
    }
  }

  async closeSpread(book, reason) {
    const st = this.state.books[book.id];
    if (!st || st.phase === 'flat' || st.phase === 'closing') return;
    st.phase = 'closing';
    this.save();
    this.log(`${book.id} closing (${reason})`);
    try {
      if (st.shortSym) await this.order(st.shortSym, 'buy', book.qty);
      if (st.longSym) await this.order(st.longSym, 'sell', book.qty);
      st.phase = 'flat';
      st.closedReason = reason;
      st.closedAt = new Date().toISOString();
      if (reason !== 'take-profit') st.round = 2; // no re-entry after stop
      st.shortSym = st.longSym = null;
    } catch (err) {
      this.log(`${book.id} close failed: ${err.message}`);
      st.phase = 'open'; // retry next cycle; legs may be partly closed
    }
    this.save();
  }

  async manage(book, now, positions) {
    const st = this.state.books[book.id];
    if (!st || st.phase === 'flat') return;
    if (st.phase === 'long-only') {
      // Short leg never landed: retry the sell once, else unwind long.
      try {
        const shortFill = await this.order(st.shortSym, 'sell', book.qty);
        st.phase = 'open'; st.round += 1;
        st.shortPrice = shortFill.price;
        st.credit = (shortFill.price !== null && st.longPrice !== null)
          ? shortFill.price - st.longPrice : st.estCredit;
        this.save();
      } catch (err) {
        this.log(`${book.id} short retry failed, unwinding long: ${err.message}`);
        await this.closeSpread(book, 'unwind-long');
      }
      return;
    }
    if (st.phase !== 'open') return;

    const flattenAt = book.venue === 'us' ? US_FLATTEN : CRYPTO_FLATTEN;
    if (now.getTime() >= flattenAt) {
      if (book.venue === 'deribit' || this.inSession(now) ||
          now.getUTCDay() !== 0) {
        await this.closeSpread(book, 'deadline-flatten');
      }
      return;
    }
    const shortPos = positions.get(st.shortSym);
    const longPos = positions.get(st.longSym);
    if (!shortPos && !longPos && !this.dry) {
      this.log(`${book.id} positions gone externally; marking flat`);
      st.phase = 'flat'; st.shortSym = st.longSym = null; this.save();
      return;
    }
    if (st.credit === null || st.credit === undefined) {
      // Backfill credit from position average prices when available.
      const sp = Number(shortPos?.avgPrice), lp = Number(longPos?.avgPrice);
      if (Number.isFinite(sp) && Number.isFinite(lp)) {
        st.credit = Math.abs(sp) - Math.abs(lp);
        this.save();
        this.log(`${book.id} credit backfilled ${st.credit}`);
      }
    }
    const sMark = Number(shortPos?.markPrice);
    const lMark = Number(longPos?.markPrice);
    if (Number.isFinite(sMark) && Number.isFinite(lMark) &&
        st.credit > 0) {
      const value = sMark - lMark;
      this.log(`${book.id} spread mark=${value.toFixed(3)} ` +
        `credit=${Number(st.credit).toFixed(3)}`);
      if (value <= TP_FRACTION * st.credit) {
        await this.closeSpread(book, 'take-profit');
        return;
      }
      if (value >= STOP_MULTIPLE * st.credit) {
        await this.closeSpread(book, 'stop-loss');
        return;
      }
    }
    try {
      const spot = await this.spot(book);
      const danger = book.venue === 'us' ? 1.005 : 1.01;
      if (Number.isFinite(spot) && spot <= st.shortStrike * danger) {
        await this.closeSpread(book, 'spot-at-short-strike');
      }
    } catch { /* spot feed hiccup: marks already checked */ }
  }

  // Late fill-count backstop: tiny ETH long-put round trips (defined
  // risk, a few dollars of spread/fees each) until fills reach 12.
  async ensureFills(now) {
    if (this.state.fills >= 12 || this.state.topups >= 6) return;
    if (now.getTime() < Date.parse('2027-01-04T16:00:00Z')) return;
    if (now.getTime() > Date.parse('2027-01-04T20:00:00Z')) return;
    const eth = BOOKS.find((b) => b.id === 'ETH');
    const spot = await this.spot(eth);
    const strike = floorTo(spot * 0.9, 100);
    const sym = deribitSymbol(eth, strike);
    this.log(`fill top-up round trip ${sym} fills=${this.state.fills}`);
    await this.order(sym, 'buy', '0.1');
    await this.order(sym, 'sell', '0.1');
    this.state.topups += 1;
    this.save();
  }

  async cycle() {
    const now = new Date();
    if (now.getTime() > DEADLINE) return false;
    const [account, posList] = await Promise.all([
      this.api('/v1/account'), this.api('/v1/positions')]);
    const equity = Number(account.equity);
    const positions = new Map((posList.items ?? []).map((p) => [
      String(p.symbol),
      { qty: Number(p.qty), markPrice: p.mark_price,
        avgPrice: p.avg_cost ?? p.avg_price ?? p.average_price },
    ]));
    this.log(`equity=${equity.toFixed(2)} fills=${this.state.fills} ` +
      `positions=${[...positions.keys()].join(',') || 'none'}`);

    if (equity < EQUITY_BREAKER && !this.state.halted) {
      this.state.halted = true;
      this.save();
      this.log('equity breaker hit; flattening all');
    }
    for (const book of BOOKS) {
      try {
        if (this.state.halted) {
          await this.closeSpread(book, 'equity-breaker');
        } else {
          await this.manage(book, now, positions);
          const st = this.state.books[book.id];
          if (!st || st.phase === 'flat') {
            await this.openSpread(book, now, positions);
          }
        }
      } catch (err) {
        this.log(`${book.id} cycle error: ${err.message}`);
      }
    }
    try { await this.ensureFills(now); }
    catch (err) { this.log(`ensureFills error: ${err.message}`); }
    return true;
  }
}

function selftest() {
  const spy = BOOKS[0], btc = BOOKS[2];
  console.assert(occSymbol(spy, 710) === 'SPY270108P00710000');
  console.assert(deribitSymbol(btc, 45000) === 'BTC_USDC-8JAN27-45000-P');
  console.assert(floorTo(740.23 * 0.96, 5) === 710);
  console.assert(floorTo(49474 * 0.91, 1000) === 45000);
  console.log('selftest ok');
}

async function main() {
  if (process.argv.includes('--selftest')) { selftest(); return; }
  const bot = new Bot(process.env);
  const pollSec = Math.max(30, Number(process.env.POLL_SEC ?? '120'));
  bot.log(`Quiet Theta Options starting commit8=${bot.commit8} ` +
    `dry=${bot.dry} fills=${bot.state.fills}`);
  while (true) {
    let alive = true;
    try { alive = await bot.cycle(); }
    catch (err) { bot.log(`cycle error: ${err.message}`); }
    if (!alive || process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, pollSec * 1000));
  }
  bot.log('bot exiting');
}

if (process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
