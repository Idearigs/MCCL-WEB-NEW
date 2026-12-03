// A better diamond grade must never cost less (owner report 2026-12-03: choosing colour D,
// or a higher clarity, showed the LOWEST price).
// Run: node --test tests/pricing/   (no database, Redis or Nivoda login needed)
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const COLOURS = ['D', 'E', 'F', 'G', 'H'];
const CLARITIES = ['FL', 'IF', 'VVS1', 'VVS2', 'VS1', 'VS2', 'SI1', 'SI2'];

// ---- stub the live services before loading the pricing service ----
const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, '../../services', rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
let stock = () => [];           // (filters) => Nivoda items for that search
let searches = 0;
stub('nivodaService', { searchDiamonds: async (f) => { searches++; return { items: stock(f) } } });
stub('metalPriceService', { fetchMetalPrices: async () => ({ usd_to_gbp: 0.8 }) });
const { fitGrid, estimateDiamondPriceGBP } = require('../../services/diamondPricingService');

// Prices must rise strictly with every better colour and every better clarity.
function assertRising(grid, label) {
  for (let i = 0; i < COLOURS.length; i++) {
    for (let j = 0; j < CLARITIES.length; j++) {
      const here = `${label} ${COLOURS[i]}/${CLARITIES[j]} £${grid[i][j]}`;
      if (i > 0) assert.ok(grid[i - 1][j] > grid[i][j], `${here} is not below ${COLOURS[i - 1]} £${grid[i - 1][j]}`);
      if (j > 0) assert.ok(grid[i][j - 1] > grid[i][j], `${here} is not below ${CLARITIES[j - 1]} £${grid[i][j - 1]}`);
    }
  }
}

test('the live 1ct grids that showed the bug come out in grade order', () => {
  // Captured from the live site on 2026-12-03 (avg and min per grade, marked up):
  // natural D/VS2 £3,362 < H/VS2 £3,472; lab H/SI2 £2,189 > D/FL £715.
  const live = require('./live-grid-2026-12-03.json');
  const thin = { 'H/SI1': 1, 'H/SI2': 5, 'F/SI2': 8, 'G/SI1': 4 }; // lab grades with few stones
  for (const [type, grid] of Object.entries(live)) {
    const cells = grid.map((row, i) => row.map(([avg, min], j) => ({
      median: avg, n: type === 'lab' ? (thin[`${COLOURS[i]}/${CLARITIES[j]}`] || 10) : 10,
      baseMin: min / (type === 'lab' ? 5 : 2),
    })));
    const fitted = fitGrid(cells);
    assertRising(fitted, type);
    // Never below the cheapest real stone of that grade at cost + 10%.
    cells.forEach((row, i) => row.forEach((c, j) => assert.ok(fitted[i][j] >= Math.round(c.baseMin * 1.1) - 1)));
  }
});

test('random noisy grids with outliers and missing grades always come out in grade order', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let t = 0; t < 300; t++) {
    const cells = COLOURS.map(() => CLARITIES.map(() => {
      if (rnd() < 0.15) return null;                               // no stock for this grade
      const v = 300 + rnd() * 5000 * (rnd() < 0.1 ? 4 : 1);         // noise + the odd outlier
      return { median: v, n: 1 + Math.floor(rnd() * 10), baseMin: v * (0.2 + rnd() * 0.4) };
    }));
    if (cells.flat().every(c => !c)) continue;
    assertRising(fitGrid(cells), `random #${t}`);
  }
});

test('the price API ranks D above H and FL above SI2 even when the cheapest D/FL stones are the cheapest listed', async () => {
  // Stock where the price of the cheapest stones FALLS as the grade improves (the bug).
  const rank = { colour: Object.fromEntries(COLOURS.map((c, i) => [c, i])), clarity: Object.fromEntries(CLARITIES.map((c, i) => [c, i])) };
  stock = (f) => {
    const c = f.color?.[0], cl = f.clarity?.[0];
    if (!c || !cl) return [];
    const usd = 2000 + 150 * (rank.colour[c] ?? 5) + 100 * (rank.clarity[cl] ?? 8);   // D/FL cheapest
    return Array.from({ length: 10 }, (_, k) => ({
      id: `${c}${cl}${k}`, price: (usd + k * 20) * 100,
      diamond: { certificate: { lab: 'IGI', carats: 1.0, color: c, clarity: cl } },
    }));
  };
  const price = async (color, clarity) => (await estimateDiamondPriceGBP({ carat: '1.00', color, clarity, stoneType: 'natural', shape: 'Round' }));
  const byColour = [];
  for (const c of COLOURS) byColour.push((await price(c, 'VS2')).avg);
  for (let i = 1; i < byColour.length; i++) assert.ok(byColour[i - 1] > byColour[i], `colour prices not rising: ${byColour.join(', ')}`);
  const byClarity = [];
  for (const cl of CLARITIES) byClarity.push((await price('G', cl)).avg);
  for (let j = 1; j < byClarity.length; j++) assert.ok(byClarity[j - 1] > byClarity[j], `clarity prices not rising: ${byClarity.join(', ')}`);

  // The payment floor (min) never exceeds the price shown (avg), and a real stone is still chosen.
  const d = await price('D', 'FL');
  assert.ok(d.min > 0 && d.min < d.avg);
  assert.equal(d.chosen.color, 'D');
  assert.equal(d.estimated, false);
});

test('the grid is priced once and reused for every grade on the page', async () => {
  const before = searches;
  for (const c of COLOURS) for (const cl of CLARITIES) await estimateDiamondPriceGBP({ carat: '1.00', color: c, clarity: cl, stoneType: 'natural', shape: 'Round' });
  assert.equal(searches, before, 'expected every grade to come from the cached grid');
});

test('a grade outside the grid (colour I) still gets a price from its own stock', async () => {
  const r = await estimateDiamondPriceGBP({ carat: '1.00', color: 'I', clarity: 'VS2', stoneType: 'natural', shape: 'Round' });
  assert.ok(r.avg > 0);
});
