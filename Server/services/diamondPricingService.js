/**
 * Diamond pricing service
 * -----------------------
 * Single source of truth for turning a set of centre-diamond specs
 * (carat / clarity / colour / cut / shape / stone type / certificate) into a
 * GBP price, applying the owner's tiered markup.
 *
 * Used by:
 *   - nivodaController.getDiamondPriceBySuggestions  → the price shown on the PDP
 *   - stripeController.computeServerFloor            → the authoritative payment
 *     floor, so a tampered checkout amount can't underpay the centre stone.
 *
 * Better grade must never cost less (owner, 2026-12-03). Pricing each colour/clarity
 * on its own from the cheapest stones in stock put D below H and FL below VS2: the
 * cheapest top-grade stones are the compromised ones, some grades have only one or
 * two stones listed, and the owner's markup tiers have cliffs (a natural stone costing
 * £2,599 retails above one costing £2,600). So for the grades the PDP offers
 * (D–H × FL–SI2) we price the whole grid from live stock and fit one surface that
 * rises with every better grade:
 *   1. each grade's live stock → median marked-up price, weighted by stones found;
 *   2. divide out the standard grade premiums (COLOUR_MULT × CLARITY_MULT) and fit a
 *      monotone surface (weighted isotonic regression, log space);
 *   3. never below the raw cost of the cheapest real stone of that grade + 10%;
 *   4. multiply the premiums back in, so each step up costs strictly more.
 * Grades outside the grid, or a grid with no live stock at all, use the old
 * per-spec cascade: exact spec → broaden refinements → widen carat → model estimate.
 */

const nivodaService = require('./nivodaService');
const { centsToGBP } = require('./pricingService');
const metalPriceService = require('./metalPriceService');
const { diamondFloorGBP } = require('./engagementFloor');
const { applyMarkupGbp } = require('./diamondMarkup');

const CLARITY_MULT = { FL: 1.36, IF: 1.24, VVS1: 1.15, VVS2: 1.08, VS1: 1.05, VS2: 1.00, SI1: 0.90, SI2: 0.82, I1: 0.70, I2: 0.62 };
const COLOUR_MULT  = { D: 1.12, E: 1.08, F: 1.05, G: 1.00, H: 0.95, I: 0.90, J: 0.85, K: 0.80 };

// The grades the product page offers, best first. Prices across this grid are fitted together.
const COLOUR_SCALE  = ['D', 'E', 'F', 'G', 'H'];
const CLARITY_SCALE = ['FL', 'IF', 'VVS1', 'VVS2', 'VS1', 'VS2', 'SI1', 'SI2'];

const GRID_TTL_MS = 2 * 60 * 60 * 1000;  // same as the Nivoda search cache
const COST_FLOOR = 1.10;                 // never price a grade below its cheapest stone's cost + 10%
const MIN_RATIO = 0.85;                  // `min` (the payment floor) is this share of the shown price
const MAX_RATIO = 1.15;
const NIVODA_CONCURRENCY = 16;           // the old page fired up to ~36 searches at once; 16 keeps first loads ~half as long

// ---- small helpers -------------------------------------------------------------

const median = (xs) => {
  const s = xs.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const gradeMult = (colour, clarity) => (COLOUR_MULT[colour] ?? 1) * (CLARITY_MULT[clarity] ?? 1);

// Cap concurrent Nivoda searches so a full grid doesn't fire 40 requests at once.
let active = 0;
const waiting = [];
const limited = async (fn) => {
  if (active >= NIVODA_CONCURRENCY) await new Promise((resolve) => waiting.push(resolve));
  active++;
  try { return await fn(); } finally { active--; const next = waiting.shift(); if (next) next(); }
};

// ---- live stock for one grade --------------------------------------------------

function baseContext(specs) {
  const { carat, cut, certificate, stoneType, shape, polish, symmetry, fluorescence } = specs;
  return {
    ct: parseFloat(carat) || 1.0,
    labgrown: stoneType === 'lab-grown',
    shapeNivoda: shape ? shape.toUpperCase().replace(/[\s-]/g, '_') : undefined,
    cut, certificate, polish, symmetry, fluorescence, shape,
  };
}

// One Nivoda search with the given filter overrides (+ optional client-side cert filter).
async function searchItems(ctx, overrides, applyCert) {
  const filters = {
    minCarat: ctx.ct, maxCarat: parseFloat((ctx.ct * 1.10).toFixed(2)),
    minPrice: 0, maxPrice: 500000, labgrown: ctx.labgrown, shape: ctx.shapeNivoda, limit: 10,
    ...overrides,
  };
  const diamonds = await limited(() => nivodaService.searchDiamonds(filters));
  let items = diamonds.items || [];
  if (applyCert && ctx.certificate) {
    const certList = ctx.certificate.split(',').map(c => c.trim().toUpperCase());
    items = items.filter(d => certList.includes(d.diamond?.certificate?.lab?.toUpperCase()));
  }
  return items;
}

// Live stock for one colour/clarity at this carat/shape/type: exact refinements first,
// then broadened (refinements and certificate dropped). Returns null when nothing is listed.
async function liveCell(ctx, colour, clarity, usdToGbp) {
  const grade = { clarity: clarity ? [clarity] : undefined, color: colour ? [colour] : undefined };
  let note = 'exact';
  let items = await searchItems(ctx, {
    ...grade,
    cut: ctx.cut ? ctx.cut.split(',') : undefined,
    polish: ctx.polish ? ctx.polish.split(',') : undefined,
    symmetry: ctx.symmetry ? ctx.symmetry.split(',') : undefined,
    fluorescence: ctx.fluorescence ? ctx.fluorescence.split(',') : undefined,
    labs: ctx.certificate ? ctx.certificate.split(',') : undefined,
  }, true);
  if (!items.length) { note = 'broadened'; items = await searchItems(ctx, grade, false); }
  if (!items.length) return null;
  const bases = items.map(d => centsToGBP(d.price, usdToGbp));
  const retail = bases.map(b => applyMarkupGbp(b, ctx.labgrown));
  return {
    items, note, n: items.length,
    median: median(retail), min: Math.min(...retail), max: Math.max(...retail),
    avg: Math.round(retail.reduce((a, b) => a + b, 0) / retail.length),
    baseMin: Math.min(...bases),
  };
}

// ---- the fitted grid -----------------------------------------------------------

/**
 * Fit grade prices that never fall as the grade improves.
 * @param cells  cells[i][j] = { median, n, baseMin } or null; i = colour index (0 = best),
 *               j = clarity index (0 = best).
 * @returns fitted retail prices, same shape (null if the grid has no stock at all).
 */
function fitGrid(cells, colours = COLOUR_SCALE, clarities = CLARITY_SCALE) {
  const R = colours.length, C = clarities.length;
  const mult = (i, j) => gradeMult(colours[i], clarities[j]);
  let observed = 0;
  for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) if (cells[i][j]) observed++;
  if (!observed) return null;

  // Log of the premium-free ("normalised") price; weight = stones found (max 10).
  const y = [], w = [];
  let sum = 0, wsum = 0;
  for (let i = 0; i < R; i++) {
    y.push([]); w.push([]);
    for (let j = 0; j < C; j++) {
      const c = cells[i][j];
      if (c) {
        const v = Math.log(c.median / mult(i, j)), wt = Math.min(c.n || 1, 10);
        y[i].push(v); w[i].push(wt); sum += v * wt; wsum += wt;
      } else { y[i].push(null); w[i].push(0.001); }  // no stock: carried along by its neighbours
    }
  }
  const mean = sum / wsum;
  for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) if (y[i][j] === null) y[i][j] = mean;

  // Weighted pool-adjacent-violators: make `vals` non-increasing (best grade first).
  const pava = (vals, wts) => {
    const blocks = [];
    vals.forEach((v, k) => {
      blocks.push({ v, w: wts[k], n: 1 });
      while (blocks.length > 1 && blocks[blocks.length - 2].v < blocks[blocks.length - 1].v) {
        const b = blocks.pop(), a = blocks.pop(), ww = a.w + b.w;
        blocks.push({ v: (a.v * a.w + b.v * b.w) / ww, w: ww, n: a.n + b.n });
      }
    });
    const out = [];
    blocks.forEach(b => { for (let k = 0; k < b.n; k++) out.push(b.v); });
    return out;
  };

  // Alternate rows and columns until both directions are (nearly) monotone.
  const fit = y.map(r => r.slice());
  for (let it = 0; it < 60; it++) {
    let moved = 0;
    for (let i = 0; i < R; i++) {
      const next = pava(fit[i], w[i]);
      for (let j = 0; j < C; j++) { moved = Math.max(moved, Math.abs(next[j] - fit[i][j])); fit[i][j] = next[j]; }
    }
    for (let j = 0; j < C; j++) {
      const next = pava(fit.map(r => r[j]), w.map(r => r[j]));
      for (let i = 0; i < R; i++) { moved = Math.max(moved, Math.abs(next[i] - fit[i][j])); fit[i][j] = next[i]; }
    }
    if (moved < 1e-9) break;
  }

  // Exact monotonicity, plus the cost floor: walk from the worst grade to the best, and
  // never let a grade sit below a worse one or below its own cheapest stone's cost + 10%.
  for (let i = R - 1; i >= 0; i--) {
    for (let j = C - 1; j >= 0; j--) {
      let v = fit[i][j];
      if (i + 1 < R) v = Math.max(v, fit[i + 1][j]);
      if (j + 1 < C) v = Math.max(v, fit[i][j + 1]);
      const c = cells[i][j];
      if (c && c.baseMin > 0) v = Math.max(v, Math.log((c.baseMin * COST_FLOOR) / mult(i, j)));
      fit[i][j] = v;
    }
  }

  // Back to pounds with the grade premiums (strictly higher for every better grade).
  return fit.map((row, i) => row.map((v, j) => Math.round(Math.exp(v) * mult(i, j))));
}

// Grid of live stock for this carat / shape / type / refinements, fitted. Cached per
// family; concurrent requests for the same family share one build.
const gridMemo = new Map();
const familyKey = (ctx) => JSON.stringify([ctx.ct, ctx.labgrown, ctx.shapeNivoda || '', ctx.cut || '', ctx.polish || '', ctx.symmetry || '', ctx.fluorescence || '', ctx.certificate || '']);
async function getGrid(ctx, usdToGbp) {
  const key = familyKey(ctx);
  const hit = gridMemo.get(key);
  if (hit && hit.exp > Date.now()) return hit.promise;
  const promise = (async () => {
    const cells = await Promise.all(COLOUR_SCALE.map(colour =>
      Promise.all(CLARITY_SCALE.map(clarity => liveCell(ctx, colour, clarity, usdToGbp).catch(() => null)))));
    return { cells, fitted: fitGrid(cells) };
  })();
  gridMemo.set(key, { exp: Date.now() + GRID_TTL_MS, promise });
  promise.catch(() => gridMemo.delete(key));
  if (gridMemo.size > 500) gridMemo.delete(gridMemo.keys().next().value);
  return promise;
}

// ---- the old per-spec cascade (grades outside the grid, or no stock at all) ----

async function cascadePrice(ctx, colour, clarity, usdToGbp) {
  const own = await liveCell(ctx, colour, clarity, usdToGbp);
  if (own) return { min: own.min, avg: own.avg, max: own.max, items: own.items, estimated: false, note: own.note };

  const summary = (items) => {
    const retail = items.map(d => applyMarkupGbp(centsToGBP(d.price, usdToGbp), ctx.labgrown));
    return { min: Math.min(...retail), avg: Math.round(retail.reduce((a, b) => a + b, 0) / retail.length), max: Math.max(...retail) };
  };
  const wide = { minCarat: parseFloat((ctx.ct * 0.85).toFixed(2)), maxCarat: parseFloat((ctx.ct * 1.30).toFixed(2)) };
  // Widen the carat band a little (stones just off the target size), still the exact grade.
  let items = await searchItems(ctx, { clarity: clarity ? [clarity] : undefined, color: colour ? [colour] : undefined, ...wide }, false);
  if (items.length) return { ...summary(items), items, estimated: true, note: 'estimated' };
  // Model estimate: any grade at ~this carat/shape/type, scaled by the grade premiums.
  items = await searchItems(ctx, wide, false);
  if (items.length) {
    const s = summary(items), k = gradeMult(colour, clarity);
    return { min: Math.round(s.min * k), avg: Math.round(s.avg * k), max: Math.round(s.max * k), items: [], estimated: true, note: 'estimated' };
  }
  // Pure model (no live stock at all for this shape/size): the marked-up 0.5ct G/VS2
  // floor for the shape, scaled by carat (~carat^1.9) and the grade premiums.
  const caratFactor = Math.pow((ctx.ct || 0.5) / 0.5, 1.9);
  const baseEst = diamondFloorGBP(ctx.shape) * caratFactor * gradeMult(colour, clarity) * (ctx.labgrown ? 0.35 : 1);
  const est = applyMarkupGbp(baseEst, ctx.labgrown);
  return { min: Math.round(est * 0.9), avg: Math.round(est), max: Math.round(est * 1.15), items: [], estimated: true, note: 'estimated' };
}

// ---- public --------------------------------------------------------------------

/**
 * @param {object} specs { carat, clarity, color, cut, certificate, stoneType, shape, polish, symmetry, fluorescence }
 * @returns {Promise<{min:number, avg:number, max:number, count:number, estimated:boolean, priceBasis:string}>}
 *          Prices are GBP, markup already applied. `avg` is the price to show and charge;
 *          `min` is the conservative figure to use for a payment floor.
 */
async function estimateDiamondPriceGBP(specs = {}) {
  const ctx = baseContext(specs);
  const colour = specs.color ? String(specs.color).toUpperCase() : undefined;
  const clarity = specs.clarity ? String(specs.clarity).toUpperCase() : undefined;

  const metalPrices = await metalPriceService.fetchMetalPrices();
  const usdToGbp = metalPrices.usd_to_gbp || 0.79;

  let result = null;
  const ci = COLOUR_SCALE.indexOf(colour), li = CLARITY_SCALE.indexOf(clarity);
  if (ci >= 0 && li >= 0) {
    const grid = await getGrid(ctx, usdToGbp);
    const price = grid.fitted && grid.fitted[ci][li];
    if (price > 0) {
      const own = grid.cells[ci][li];
      result = {
        min: Math.round(price * MIN_RATIO), avg: price, max: Math.round(price * MAX_RATIO),
        items: own ? own.items : [], estimated: !own, note: own ? own.note : 'estimated',
      };
    }
  }
  if (!result) result = await cascadePrice(ctx, colour, clarity, usdToGbp);

  // Shape a raw Nivoda item into a compact diamond record (specs + marked-up GBP price)
  // for the PDP suggestions and for the owner's "diamond to source" email.
  const fmt = (d) => {
    const c = d.diamond?.certificate || {};
    return {
      nivodaId: d.id || d.diamond?.id || null,
      certNumber: c.certNumber || null,
      lab: c.lab || null,
      shape: c.shape || null,
      carat: c.carats ?? null,
      color: c.color || null,
      clarity: c.clarity || null,
      cut: c.cut || null,
      priceGBP: applyMarkupGbp(centsToGBP(d.price, usdToGbp), ctx.labgrown),
      video: d.diamond?.video || null,
      image: d.diamond?.image || null,
    };
  };

  // When the exact spec isn't available (estimated), gather similar AVAILABLE stones.
  // Prefer any the cascade already matched; otherwise do one relaxed search (same
  // shape/type, carat ±~30%, any clarity/colour/cut), closest-carat first, capped at 6.
  let suggestions = [];
  if (result.estimated) {
    let pool = (result.items && result.items.length) ? result.items : [];
    if (!pool.length) {
      try {
        const relaxed = await limited(() => nivodaService.searchDiamonds({
          minCarat: parseFloat((ctx.ct * 0.7).toFixed(2)), maxCarat: parseFloat((ctx.ct * 1.35).toFixed(2)),
          minPrice: 0, maxPrice: 500000, labgrown: ctx.labgrown, shape: ctx.shapeNivoda, limit: 12,
        }));
        pool = relaxed.items || [];
      } catch { /* no suggestions if the relaxed search fails */ }
    }
    suggestions = pool
      .slice()
      .sort((a, b) => Math.abs((a.diamond?.certificate?.carats || 0) - ctx.ct) - Math.abs((b.diamond?.certificate?.carats || 0) - ctx.ct))
      .slice(0, 6)
      .map(fmt);
  }

  return {
    min: result.min, avg: result.avg, max: result.max,
    count: (result.items || []).length,
    items: result.items || [],
    estimated: result.estimated, priceBasis: result.note,
    available: !result.estimated,                                    // exact/broadened => true
    chosen: (result.items && result.items[0]) ? fmt(result.items[0]) : null, // representative stone to source
    suggestions,
  };
}

module.exports = { estimateDiamondPriceGBP, fitGrid, CLARITY_MULT, COLOUR_MULT, COLOUR_SCALE, CLARITY_SCALE };
