/**
 * Site-wide on/off switches.
 *
 * WATCHES_ENABLED: watches are hidden for now (owner, 17 Dec 2026). The shop's POS stock
 * can't yet be matched to the website's watch catalogue, so every watch link, section and
 * page is switched off rather than removed. Set to true to bring them all back. The SEO
 * server has the same switch (WATCHES_ENABLED env var in Client/seo/server.mjs).
 * Watch repairs is a service, not the watch shop, so it stays.
 */
export const WATCHES_ENABLED = false;

/** True for the watch shop's own pages (listing, brand, collection and watch pages). */
export const isWatchShopPath = (to: string): boolean =>
  /^\/(watches|roamer|briston|festina|collections)(\/|$|\?)/.test(to) || /^\/(roamer|briston|festina)-watches/.test(to);
