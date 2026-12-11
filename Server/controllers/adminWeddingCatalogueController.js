/**
 * Admin writes for the Allied Gold wedding catalogue (wedding_variations / wedding_designs).
 *
 * PUT /admin/wedding-rings/catalogue-prices
 *   body: { prices: [{ sku, price }], dryRun?: boolean }
 * Sets the price of every catalogue variation with that Allied SKU, then recomputes the
 * "from / to" range of each design it touched. One transaction; dryRun rolls it back and only
 * reports what would change. Composed designs (Diamond Cut / Two Colour) are priced from
 * wedding_pattern_prices and are not touched.
 */
const pool = require('../config/pool');

const MAX_ROWS = 20000;

exports.updateCataloguePrices = async (req, res) => {
  const list = Array.isArray(req.body?.prices) ? req.body.prices : null;
  const dryRun = req.body?.dryRun === true;
  if (!list || !list.length) return res.status(400).json({ success: false, message: 'prices must be a non-empty array' });
  if (list.length > MAX_ROWS) return res.status(400).json({ success: false, message: `at most ${MAX_ROWS} prices per call` });

  const skus = []; const prices = []; const seen = new Set();
  for (const p of list) {
    const sku = typeof p?.sku === 'string' ? p.sku.trim() : '';
    const price = Number(p?.price);
    if (!sku || !(price > 0) || price >= 1e7) return res.status(400).json({ success: false, message: `Invalid price row: ${JSON.stringify(p)}` });
    if (seen.has(sku)) return res.status(400).json({ success: false, message: `Duplicate SKU: ${sku}` });
    seen.add(sku); skus.push(sku); prices.push(Math.round(price * 100) / 100);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const before = await client.query(
      'SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE v.price IS DISTINCT FROM t.price)::int AS changed FROM wedding_variations v JOIN unnest($1::text[], $2::numeric[]) AS t(sku, price) ON v.sku = t.sku',
      [skus, prices]);
    const upd = await client.query(
      `UPDATE wedding_variations v SET price = t.price
         FROM unnest($1::text[], $2::numeric[]) AS t(sku, price)
        WHERE v.sku = t.sku
        RETURNING v.design_id, v.sku`, [skus, prices]);
    const matched = new Set(upd.rows.map((r) => r.sku));
    const designs = [...new Set(upd.rows.map((r) => r.design_id))];
    const ranges = await client.query(
      `UPDATE wedding_designs d SET price_from = s.mn, price_to = s.mx
         FROM (SELECT design_id, MIN(price) AS mn, MAX(price) AS mx
                 FROM wedding_variations
                WHERE design_id = ANY($1::text[]) AND price IS NOT NULL
                GROUP BY design_id) s
        WHERE d.design_id = s.design_id AND COALESCE(d.pricing_model, '') NOT LIKE 'base%'
        RETURNING d.design_id`, [designs]);
    await client.query(dryRun ? 'ROLLBACK' : 'COMMIT');
    const unmatched = skus.filter((s) => !matched.has(s));
    return res.json({
      success: true, dryRun,
      data: {
        received: skus.length, variationRows: upd.rowCount, pricesChanged: before.rows[0].changed,
        designsRepriced: ranges.rowCount, unmatchedCount: unmatched.length, unmatched: unmatched.slice(0, 50),
      },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('updateCataloguePrices error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update catalogue prices' });
  } finally {
    client.release();
  }
};

/**
 * PUT /admin/wedding-rings/catalogue-designs
 *   body: { designs: [{ id, name?, collection?, description?, shortDescription?, descriptionExample? }], dryRun?: boolean }
 * Corrects the shop-facing text of catalogue designs: name → product_name (the Allied
 * design_name is kept as imported), collection, and description → description_template
 * (the PDP copy, with {metal} filled in), short_description and description_example.
 * Only the fields given change. One transaction;
 * dryRun rolls back and reports before/after.
 */
const DESIGN_FIELDS = {
  name: 'product_name', collection: 'collection', description: 'description_template',
  shortDescription: 'short_description', descriptionExample: 'description_example',
};

exports.updateCatalogueDesigns = async (req, res) => {
  const list = Array.isArray(req.body?.designs) ? req.body.designs : null;
  const dryRun = req.body?.dryRun === true;
  if (!list || !list.length || list.length > 2000) return res.status(400).json({ success: false, message: 'designs must be a non-empty array (at most 2000)' });
  const rows = []; const seen = new Set();
  for (const d of list) {
    const id = typeof d?.id === 'string' ? d.id.trim() : '';
    if (!id || seen.has(id)) return res.status(400).json({ success: false, message: `Missing or duplicate id: ${JSON.stringify(d)}` });
    seen.add(id);
    const set = {};
    for (const [k, col] of Object.entries(DESIGN_FIELDS)) {
      if (d[k] === undefined) continue;
      const v = typeof d[k] === 'string' ? d[k].trim() : '';
      if (!v || v.length > 2000) return res.status(400).json({ success: false, message: `Invalid ${k} for ${id}` });
      set[col] = v;
    }
    if (!Object.keys(set).length) return res.status(400).json({ success: false, message: `Nothing to change for ${id}` });
    rows.push({ id, set });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const changes = []; const missing = [];
    for (const { id, set } of rows) {
      const cols = Object.keys(set);
      const before = await client.query(`SELECT design_id, ${cols.join(', ')} FROM wedding_designs WHERE design_id = $1`, [id]);
      if (!before.rowCount) { missing.push(id); continue; }
      const assigns = cols.map((c, i) => `${c} = $${i + 2}`).join(', ');
      await client.query(`UPDATE wedding_designs SET ${assigns} WHERE design_id = $1`, [id, ...cols.map((c) => set[c])]);
      changes.push({ id, before: before.rows[0], after: set });
    }
    if (missing.length) { await client.query('ROLLBACK'); return res.status(404).json({ success: false, message: 'Unknown design ids', missing }); }
    await client.query(dryRun ? 'ROLLBACK' : 'COMMIT');
    return res.json({ success: true, dryRun, data: { updated: changes.length, changes } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('updateCatalogueDesigns error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update catalogue designs' });
  } finally {
    client.release();
  }
};
