const axios = require('axios');
const cache = require('./cacheService');

const NIVODA_STAGING_URL = 'https://intg-customer-staging.nivodaapi.net/api/diamonds';
const NIVODA_PROD_URL    = 'https://integrations.nivoda.net/api/diamonds';

const NIVODA_API_URL   = NIVODA_PROD_URL;
// Nivoda trade-account login comes from the environment (Coolify), never from source.
const STAGING_EMAIL    = process.env.NIVODA_EMAIL || '';
const STAGING_PASSWORD = process.env.NIVODA_PASSWORD || '';
if (!STAGING_EMAIL || !STAGING_PASSWORD) {
  console.warn('[nivoda] NIVODA_EMAIL / NIVODA_PASSWORD are not set: live diamond search and pricing will fail until they are.');
}

class NivodaService {
  constructor() {
    this.token       = null;
    this.tokenExpiry = null;
  }

  async authenticate(email = STAGING_EMAIL, password = STAGING_PASSWORD) {
    try {
      const query = `{authenticate{username_and_password(username:"${email}", password:"${password}") {token}}}`;
      const response = await axios.post(NIVODA_API_URL, { query }, { timeout: 15000 });
      if (response.data.errors) throw new Error(response.data.errors[0].message);
      this.token       = response.data.data.authenticate.username_and_password.token;
      this.tokenExpiry = Date.now() + (6 * 60 * 60 * 1000); // 6 hours
      console.log('✅ Nivoda Auth Success');
      return this.token;
    } catch (error) {
      console.error('❌ Nivoda Auth Failed:', error.message);
      throw error;
    }
  }

  async ensureToken(email = STAGING_EMAIL, password = STAGING_PASSWORD) {
    if (!this.token || Date.now() > this.tokenExpiry) {
      await this.authenticate(email, password);
    }
    return this.token;
  }

  /**
   * Run an authenticated GraphQL query, transparently re-authenticating and
   * retrying once if Nivoda rejects the token.
   *
   * Nivoda's JWT lifetime is shorter than our optimistic 6-hour cache window, so
   * a token can be rejected as expired while we still consider it valid. When the
   * response carries an auth error ("jwt expired", "token", "unauthorized"), we
   * drop the cached token, re-authenticate and replay the query one time. The
   * query is built from a factory so the fresh token is injected on the retry.
   */
  async runAuthedQuery(buildRequest, { email = STAGING_EMAIL, password = STAGING_PASSWORD, timeout = 30000 } = {}) {
    const isAuthError = (resp) =>
      Array.isArray(resp?.data?.errors) &&
      resp.data.errors.some(e => /jwt|token|unauth|expired|not authenticated/i.test(e?.message || ''));

    const token = await this.ensureToken(email, password);
    let response = await axios.post(NIVODA_API_URL, buildRequest(token), { timeout });

    if (isAuthError(response)) {
      console.warn('⚠️ Nivoda token rejected — re-authenticating and retrying once');
      this.token = null;
      this.tokenExpiry = null;
      const freshToken = await this.authenticate(email, password);
      response = await axios.post(NIVODA_API_URL, buildRequest(freshToken), { timeout });
    }

    return response;
  }

  /**
   * Search diamonds.
   * Prices returned are in GBP cents (e.g. 295000 = £2,950.00).
   * Divide by 100 in the controller to get pounds.
   */
  async searchDiamonds(filters = {}, email = STAGING_EMAIL, password = STAGING_PASSWORD) {
    // Cache key based on all filter params — 2 hour TTL (prices refresh daily)
    const cacheKey = `nivoda:diamonds:${JSON.stringify(filters)}`;
    const cached = await cache.get(cacheKey);
    if (cached) return cached;
    // Identical searches already on their way to Nivoda share one request (the product
    // page prices a whole colour × clarity grid at once, from several requests).
    if (!this.inflight) this.inflight = new Map();
    if (this.inflight.has(cacheKey)) return this.inflight.get(cacheKey);
    const pending = this.searchDiamondsLive(filters, cacheKey, email, password)
      .finally(() => this.inflight.delete(cacheKey));
    this.inflight.set(cacheKey, pending);
    return pending;
  }

  async searchDiamondsLive(filters, cacheKey, email = STAGING_EMAIL, password = STAGING_PASSWORD) {
    try {
      const colorArray   = filters.color?.length   ? filters.color.map(c => c.toUpperCase()).join(',')   : 'D,E,F,G,H,I';
      const clarityArray = filters.clarity?.length  ? filters.clarity.map(c => c.toUpperCase()).join(',') : 'VS1,VS2,VVS1,VVS2,IF';
      const cutArray     = filters.cut?.length      ? filters.cut.map(c => c.toUpperCase()).join(',')     : 'EX,VG,G';

      const minPriceCents = Math.round((filters.minPrice || 0) * 100);
      const maxPriceCents = Math.round((filters.maxPrice || 5000000) * 100);

      const labgrown = filters.labgrown === true ? 'true' : 'false';
      const shapeFilter      = filters.shape?.length      ? `shapes:      ["${filters.shape.toUpperCase().replace(/[\s-]/g, '_')}"]` : '';
      const polishFilter     = filters.polish?.length     ? `polish:      [${filters.polish.map(p => p.toUpperCase()).join(',')}]` : '';
      const symmetryFilter   = filters.symmetry?.length   ? `symmetry:    [${filters.symmetry.map(s => s.toUpperCase()).join(',')}]` : '';
      const fluorFilter      = filters.fluorescence?.length ? `fluorescence: [${filters.fluorescence.map(f => f.toUpperCase()).join(',')}]` : '';
      // lab filter removed — Nivoda deprecated this GraphQL field; filter by certificate client-side

      const query = `query ($token: String!) {
        as(token: $token) {
          diamonds_by_query(
            query: {
              labgrown: ${labgrown}
              color:    [${colorArray}]
              clarity:  [${clarityArray}]
              cut:      [${cutArray}]
              sizes:    { from: ${filters.minCarat || 0.5}, to: ${filters.maxCarat || 10} }
              dollar_value: { from: ${minPriceCents}, to: ${maxPriceCents} }
              ${shapeFilter}
              ${polishFilter}
              ${symmetryFilter}
              ${fluorFilter}
            }
            limit:  ${Math.min(filters.limit || 20, 50)}
            offset: ${filters.offset || 0}
            order:  { type: price, direction: ASC }
          ) {
            items {
              id
              price
              markup_price
              diamond {
                id
                image
                video
                availability
                certificate {
                  id
                  lab
                  shape
                  certNumber
                  carats
                  clarity
                  color
                  cut
                }
              }
            }
            total_count
          }
        }
      }`;

      const response = await this.runAuthedQuery(
        (token) => ({ query, variables: { token } }),
        { email, password, timeout: 30000 }
      );

      if (response.data.errors) {
        console.error('Nivoda GraphQL Errors:', JSON.stringify(response.data.errors, null, 2));
        throw new Error(response.data.errors[0].message);
      }

      const result = response.data.data.as.diamonds_by_query;
      // IMPORTANT: leave `price` as the raw Nivoda COST (base). The owner's markup
      // (diamondMarkup.js — the only markup we apply) is added exactly once downstream
      // (nivodaController for display, diamondPricingService for pricing). We deliberately
      // do NOT fold in Nivoda's own `markup_price` here — doing so double-marked every
      // stone (e.g. a 0.8ct lab stone read £6,964 instead of ~£1,740).
      await cache.set(cacheKey, result, 2 * 60 * 60); // 2 hours
      return result;
    } catch (error) {
      console.error('❌ Diamond Search Failed:', error.message);
      if (error.response?.data) {
        console.error('Nivoda Response:', JSON.stringify(error.response.data, null, 2));
      }
      // Re-throw with the actual Nivoda error message so it surfaces in the API response
      if (error.response?.data?.errors?.length) {
        const nivodaMsg = error.response.data.errors.map(e => e.message).join('; ');
        throw new Error(`Nivoda: ${nivodaMsg}`);
      }
      throw error;
    }
  }

  async getDiamondById(diamondId, email = STAGING_EMAIL, password = STAGING_PASSWORD) {
    try {
      const query = `query ($token: String!) {
        as(token: $token) {
          get_diamond_by_id(diamond_id: "${diamondId}") {
            id
            price
            diamond {
              id
              image
              video
              availability
              certificate {
                id
                lab
                shape
                certNumber
                carats
                clarity
                color
                cut
              }
            }
          }
        }
      }`;

      const response = await this.runAuthedQuery(
        (token) => ({ query, variables: { token } }),
        { email, password }
      );
      if (response.data.errors) throw new Error(response.data.errors[0].message);
      return response.data.data.as.get_diamond_by_id;
    } catch (error) {
      console.error('❌ Get Diamond Failed:', error.message);
      throw error;
    }
  }

  async searchGemstones(filters = {}, email = STAGING_EMAIL, password = STAGING_PASSWORD) {
    try {
      const colorArray = filters.color?.length
        ? filters.color.join('","')
        : 'Red","Pink","Blue","Green","Yellow';

      const query = `query ($token: String!) {
        as(token: $token) {
          gemstones_by_query(
            query: {
              color: ["${colorArray}"]
              sizes: { from: ${filters.minCarat || 0.5}, to: ${filters.maxCarat || 10} }
            }
            limit: ${Math.min(filters.limit || 20, 50)}
          ) {
            items {
              id
              price
              gemstone {
                id
                image
              }
            }
            total_count
          }
        }
      }`;

      const response = await this.runAuthedQuery(
        (token) => ({ query, variables: { token } }),
        { email, password }
      );
      if (response.data.errors) throw new Error(response.data.errors[0].message);
      return response.data.data.as.gemstones_by_query;
    } catch (error) {
      console.error('❌ Gemstone Search Failed:', error.message);
      throw error;
    }
  }
  // Estimate center stone price from Nivoda by shape + carat.
  // Returns the median GBP price from the cheapest 5 matching diamonds, or null on failure.
  async estimateDiamondPrice(shape, carats, labgrown = false, email = STAGING_EMAIL, password = STAGING_PASSWORD) {
    try {
      const ct = parseFloat(carats) || 0;
      if (ct <= 0) return null;

      // Carat band: from the exact carat up to +10%. Diamond prices jump hard at
      // round carats, so including sub-carat stones (e.g. 0.90 for a "1ct") badly
      // under-prices the selection.
      const caratMin = ct;
      const caratMax = parseFloat((ct * 1.10).toFixed(2));
      const nivodaShape = shape?.toUpperCase().replace(/[\s-]/g, '_') || '';

      // Base quality standard: G/H colour + VS2 clarity.
      // These are the most popular engagement ring specs and give the "starting from"
      // price customers expect to see. D/E/F + VVS stones are 3-5× more expensive
      // and would skew the estimate far above realistic retail pricing.
      const query = `query ($token: String!) {
        as(token: $token) {
          diamonds_by_query(
            query: {
              labgrown: ${labgrown ? 'true' : 'false'}
              sizes: { from: ${caratMin}, to: ${caratMax} }
              ${nivodaShape ? `shapes: ["${nivodaShape}"]` : ''}
              color: [G,H]
              clarity: [VS2]
              cut: [EX,VG,G]
            }
            limit: 20
            offset: 0
            order: { type: price, direction: ASC }
          ) {
            items { id price markup_price }
          }
        }
      }`;

      const response = await this.runAuthedQuery(
        (token) => ({ query, variables: { token } }),
        { email, password, timeout: 15000 }
      );
      if (response.data.errors) return null;

      const items = response.data.data?.as?.diamonds_by_query?.items || [];
      if (!items.length) return null;

      // Prices are in USD cents → convert to USD dollars. Use markup_price (retail,
      // with the owner's Nivoda markup) so the estimate reflects selling price.
      // Trimmed mean (drop bottom & top 25%) to avoid outlier distortion.
      const prices = items.map(d => (d.markup_price != null && d.markup_price > 0 ? d.markup_price : d.price) / 100).sort((a, b) => a - b);
      const drop = Math.floor(prices.length * 0.25);
      const trimmed = prices.slice(drop, prices.length - drop || undefined);
      const avg = trimmed.reduce((s, p) => s + p, 0) / trimmed.length;
      return parseFloat(avg.toFixed(2));
    } catch {
      return null;
    }
  }
}

module.exports = new NivodaService();
