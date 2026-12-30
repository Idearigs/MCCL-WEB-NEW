import React, { useEffect, useMemo, useRef, useState } from "react";
import { WATCHES_ENABLED } from "@/config/features";
import { Link, useNavigate } from "react-router-dom";
import API_BASE_URL, { getMediaUrl } from "../../config/api";
import { T, FONT_DISPLAY, FONT_BODY } from "./tokens";

/**
 * SearchOverlayV2 — the search panel.
 * Design: design_handoff_mcculloch_account_search_saved (Search panel). An overlay that
 * drops from the header (desktop) or fills the screen (mobile), with an Italiana input,
 * three states (idle / results / no-results) and results GROUPED by category.
 *
 * Matching is token-based: the query is lowercased, split on whitespace, and every token
 * must appear in an item's name + spec + keyword string + group (the handoff's fix for
 * two-word queries). The catalogue is the site's real /products feed.
 */

const M2 = T.textMuted; // was #8A8377 (3.5:1): secondary text uses the palette muted
const A9 = T.textMuted; // was #A9A196 (2.4:1)
// Watches are switched off for now (config/features.ts), so their tile and results are left out.
const GROUP_ORDER = ["Engagement rings", "Wedding rings", "Jewellery", ...(WATCHES_ENABLED ? ["Watches"] : [])];
const POPULAR = ["Solitaire", "Hidden halo", "Platinum", "Emerald cut", "Eternity", "Pear cut"];
const RECENT_KEY = "mcculloch_recent_searches";

const GUIDES = [
  { title: "How to measure a ring size at home", kind: "Guide", to: "/customer-service", kw: "size sizing measure fit" },
  { title: "Clarity, colour and cut, in plain English", kind: "Guide", to: "/diamond-guide", kw: "clarity colour cut grading diamond stone" },
  { title: "Choosing between platinum and white gold", kind: "Guide", to: "/customer-service", kw: "platinum white gold metal" },
  { title: "What a halo setting actually does", kind: "Journal", to: "/engagement-rings", kw: "halo setting hidden" },
  { title: "Why we hold no stock", kind: "Journal", to: "/our-story", kw: "made to order stock bespoke" },
  { title: "Resetting an inherited stone", kind: "Journal", to: "/bespoke-design", kw: "reset inherited remodelling stone" },
];

const money = (n?: number) => (n == null || isNaN(n) ? "" : "£" + Math.round(n).toLocaleString("en-GB"));

// Bounded Levenshtein distance — returns early once it exceeds `max` (returns max+1).
// Used for typo correction against the catalogue vocabulary.
const levenshtein = (a: string, b: string, max: number): number => {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev = new Array(b.length + 1);
  const cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1; // whole row already over budget
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length];
};

// Query aliases → the vocabulary that actually appears in the product data. Token search
// requires every token to hit, so a token also hits if any of its aliases is present.
// This lets people describe a piece ("two stone", "diamond", "rose") without the name.
const ALIASES: Record<string, string[]> = {
  two: ["2"], three: ["3"], four: ["4"], five: ["5"],
  "2": ["two"], "3": ["three"], "4": ["four"],
  diamonds: ["diamond"], stones: ["stone"], rings: ["ring"], bands: ["band"],
  earrings: ["earring"], necklaces: ["necklace"], bracelets: ["bracelet"],
  studs: ["stud"], halos: ["halo"], solitaires: ["solitaire"], pendants: ["pendant"],
  "3-stone": ["trilogy", "three stone"], trilogy: ["three stone", "3 stone"],
};

// Global metal ids (same across every product; see render-audit) → colour, so a query that
// names a metal can pick the matching per-metal render and pre-select it on the PDP.
const METAL_COLOUR_ID: Record<string, string> = {
  yellow: "39b04f2f-1d7f-442a-b1f6-dc355c7b5976",
  white: "99297e85-1558-40e3-9e32-be59384da430",
  rose: "15d201d9-089b-43d8-9306-85f61971ae44",
};

interface DetectedMetal { colour?: "yellow" | "white" | "rose"; base?: "platinum" | "silver"; karat?: "9ct" | "14ct" | "18ct"; metalId?: string; }

// Pull a metal intent out of the raw query text: a gold colour (+ optional karat),
// or platinum / silver. Karat "9ct/14ct/18ct" is metal; a plain "1ct/0.5ct" is a
// diamond weight and deliberately ignored here.
const detectMetal = (text: string): DetectedMetal => {
  const t = ` ${text.toLowerCase()} `;
  const d: DetectedMetal = {};
  if (/\bplatinum\b|\bplat\b/.test(t)) d.base = "platinum";
  else if (/\bsilver\b/.test(t)) d.base = "silver";
  if (/\byellow\b/.test(t)) d.colour = "yellow";
  else if (/\bwhite\b/.test(t)) d.colour = "white";
  else if (/\brose\b/.test(t)) d.colour = "rose";
  const k = t.match(/\b(9|14|18)\s?(?:ct|k|kt|carat)\b/);
  if (k) d.karat = (k[1] + "ct") as DetectedMetal["karat"];
  if (d.colour) d.metalId = METAL_COLOUR_ID[d.colour];
  return d;
};

// Metal-type value understood by the PDP (metalTypeOptions), when both parts are known.
const metalTypeValue = (d: DetectedMetal): string | undefined => {
  if (d.base) return d.base;
  if (d.colour) return `${d.karat || "18ct"}-${d.colour}-gold`;
  return undefined;
};

interface Entry {
  id: string; name: string; spec: string; price?: number; image?: string; to: string; slug: string; group: string;
  images: { url: string; metalId?: string; preview?: boolean }[]; // per-metal renders for metal-aware thumbnails
  nameLc: string;   // name only (highest search weight)
  attr: string;     // category + ring types + gemstones + metals + collection (medium weight)
  desc: string;     // description paragraph (low weight, broad coverage)
}

const groupOf = (p: any): string => {
  const c = String(p?.category?.slug || p?.category?.name || p?.category || "").toLowerCase();
  if (c.includes("engagement")) return "Engagement rings";
  if (c.includes("wedding")) return "Wedding rings";
  if (c.includes("watch")) return "Watches";
  return "Jewellery";
};

// Categories whose product pages live at /<category slug>/<product slug>. This is the canonical
// URL the sitemap and canonical tags use (productPath in Client/seo/server.mjs), so search must
// link there too: a /jewellery/<slug> link is a duplicate URL competing with the canonical one.
const CANONICAL_PREFIX = new Set(["engagement-rings", "rings", "earrings", "necklaces", "bracelets"]);

// Route a search hit to the correct (V2) product page for its category, not the legacy
// /product/:slug page. Rings/jewellery use ProductDetailV2; wedding + watches have their own.
const routeFor = (group: string, slug: string, categorySlug: string): string => {
  if (!slug) return "#";
  if (CANONICAL_PREFIX.has(categorySlug)) return `/${categorySlug}/${slug}`;
  if (group === "Engagement rings") return `/engagement-rings/${slug}`;
  if (group === "Wedding rings") return `/wedding-rings/${slug}`;
  if (group === "Watches") return `/watches/${slug}`;
  return `/jewellery/${slug}`;
};

interface SearchOverlayV2Props {
  isOpen: boolean;
  onClose: () => void;
  isMobile: boolean;
  topOffset?: number; // desktop: header bottom, so the panel tucks under the header
}

const SearchOverlayV2: React.FC<SearchOverlayV2Props> = ({ isOpen, onClose, isMobile, topOffset = 100 }) => {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [catalogue, setCatalogue] = useState<Entry[]>([]);
  const [recents, setRecents] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  // Load the full catalogue once, the first time search opens (the list endpoint defaults
  // to 24 per page, so we ask for a large page — client-side token search needs every
  // product, not just page one). Fetching it on every page view cost ~130 KB per visit.
  useEffect(() => {
    if (!isOpen || catalogue.length) return;
    fetch(`${API_BASE_URL}/products?limit=1000`)
      .then((r) => r.json())
      .then((d) => {
        if (!d?.success) return;
        const list: any[] = d.data?.products || d.data || [];
        setCatalogue(
          list.map((p) => {
            const collection = p.collection?.name || "";
            const cat = p.category?.name || (typeof p.category === "string" ? p.category : "") || "";
            const ringTypes = (p.ringTypes || []).map((t: any) => t.name).join(" ");
            const gems = (p.gemstones || []).map((g: any) => g.name).join(" ");
            const metals = [p.primary_metal?.name, ...(p.available_metals || []).map((m: any) => m.name)].filter(Boolean).join(" ");
            // Prefer a descriptive spec line: ring style + primary metal, else category
            const styleBits = [ringTypes.split(" ")[0], p.primary_metal?.name].filter(Boolean).join(" · ");
            const spec = styleBits || [collection, cat].filter(Boolean).join(" · ");
            // list serializer returns a pre-formatted price string; use the numeric fields
            const priceNum = p.sale_price ?? p.base_price ?? (typeof p.price === "number" ? p.price : undefined);
            const group = groupOf(p);
            const images = (p.images || []).map((im: any) => ({
              url: typeof im === "string" ? im : im.url,
              metalId: im?.metal_id || undefined,
              preview: !!im?.is_metal_preview,
            })).filter((im: any) => im.url);
            return {
              id: String(p.id),
              name: p.name,
              spec,
              price: priceNum != null ? Number(priceNum) : undefined,
              image: p.image?.url || images[0]?.url || p.featured_image,
              to: routeFor(group, p.slug, String(p.category?.slug || "").toLowerCase()),
              slug: String(p.slug || ""),
              group,
              images,
              nameLc: String(p.name || "").toLowerCase(),
              attr: `${cat} ${ringTypes} ${gems} ${metals} ${collection}`.toLowerCase(),
              desc: String(p.description || "").toLowerCase(),
            } as Entry;
          })
        );
      })
      .catch(() => {});
  }, [isOpen, catalogue.length]);

  // Recent searches + focus on open
  useEffect(() => {
    if (!isOpen) return;
    try {
      const stored = localStorage.getItem(RECENT_KEY);
      if (stored) setRecents(JSON.parse(stored).slice(0, 4));
    } catch {}
    const t = setTimeout(() => inputRef.current?.focus(), 60);
    return () => clearTimeout(t);
  }, [isOpen]);

  // Escape closes; lock body scroll on mobile full-screen
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    if (isMobile) document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = ""; };
  }, [isOpen, isMobile, onClose]);

  const q = query.trim().toLowerCase();
  const rawTokens = q.split(/\s+/).filter(Boolean);
  // A token hits a haystack if the token OR any of its aliases appears in it.
  const tokenIn = (hay: string, tok: string) =>
    hay.includes(tok) || (ALIASES[tok] || []).some((a) => hay.includes(a));

  // Vocabulary: every distinct word (≥3 chars) across names + attributes + descriptions,
  // plus the guide text. Built once per catalogue; the basis for typo correction.
  const vocab = useMemo(() => {
    const set = new Set<string>();
    const add = (text: string) => { for (const w of text.split(/[^a-z0-9]+/)) if (w.length >= 3) set.add(w); };
    catalogue.forEach((e) => { add(e.nameLc); add(e.attr); add(e.desc); });
    GUIDES.forEach((g) => add(`${g.title} ${g.kw}`.toLowerCase()));
    return Array.from(set);
  }, [catalogue]);

  // Correct one token: if it already lives somewhere in the vocabulary (as a substring of
  // some word, e.g. "plat" ⊂ "platinum"), keep it; otherwise snap it to the nearest word
  // within a length-scaled edit distance. Returns null when no correction is found.
  const correctToken = (tok: string): string | null => {
    if (tok.length < 3 || /\d/.test(tok)) return null;
    // "Has a home" = the token is a fragment of a real catalogue word ("plat" ⊂ "platinum").
    // (We deliberately do NOT treat a token that merely CONTAINS a short word as homed —
    // that let "solitare" pass because "are" sits inside it, and blocked plural folding.)
    if (vocab.some((w) => w.includes(tok))) return null;
    const max = tok.length <= 4 ? 1 : 2;
    let best: string | null = null, bestD = max + 1;
    for (const w of vocab) {
      if (Math.abs(w.length - tok.length) > max) continue;
      const dd = levenshtein(tok, w, max);
      if (dd < bestD) { bestD = dd; best = w; if (dd === 1) break; }
    }
    return best;
  };

  // Corrected token list + a display flag, so the UI can say "Showing results for …".
  const correction = useMemo(() => {
    if (!rawTokens.length || !vocab.length) return { tokens: rawTokens, changed: false, text: q };
    let changed = false;
    const tokens = rawTokens.map((t) => { const c = correctToken(t); if (c && c !== t) { changed = true; return c; } return t; });
    return { tokens, changed, text: tokens.join(" ") };
  }, [q, vocab]);

  const tokens = correction.tokens;
  const hitAll = (hay: string) => tokens.every((t) => tokenIn(hay, t));

  // Score a product across weighted fields (name > attributes > description). Every token
  // must land somewhere, or the item is dropped; the total drives ranking.
  const scoreEntry = (e: Entry): number => {
    let score = 0;
    for (const tok of tokens) {
      let tokScore = 0;
      if (tokenIn(e.nameLc, tok)) tokScore = 6;
      else if (tokenIn(e.attr, tok)) tokScore = 3;
      else if (tokenIn(e.desc, tok)) tokScore = 1;
      if (tokScore === 0) return -1; // token missing → not a match
      score += tokScore;
    }
    // Small bonus for a whole-phrase name hit ("elarisa", "hidden halo")
    if (e.nameLc.includes(correction.text)) score += 5;
    return score;
  };

  const matches = useMemo(() => {
    if (!tokens.length) return [] as Entry[];
    return catalogue
      .map((e) => ({ e, s: scoreEntry(e) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.e);
  }, [correction, catalogue]);

  const guideMatches = useMemo(
    () => (tokens.length ? GUIDES.filter((g) => hitAll(`${g.title} ${g.kw}`.toLowerCase())) : []),
    [correction]
  );

  const groups = useMemo(
    () =>
      GROUP_ORDER.map((label) => {
        const items = matches.filter((m) => m.group === label);
        return { label, count: items.length === 1 ? "1 piece" : `${items.length} pieces`, items };
      }).filter((g) => g.items.length),
    [matches]
  );

  // Wedding bands and watches live in their own catalogues (not /products), so their
  // browse-tile counts come from those endpoints; their pictures are the menu's own.
  const [extraCounts, setExtraCounts] = useState<{ wedding: number; watches: number }>({ wedding: 0, watches: 0 });
  useEffect(() => {
    if (!isOpen || extraCounts.wedding || extraCounts.watches) return;
    Promise.all([
      // Count wedding designs the way the wedding page shows them: one per collection.
      fetch(`${API_BASE_URL}/wedding/designs`).then((r) => r.json()).then((d) => new Set((d?.designs || []).filter((x: any) => x.category !== "Cluster").map((x: any) => x.collection || x.name)).size).catch(() => 0),
      WATCHES_ENABLED ? fetch(`${API_BASE_URL}/watches?limit=1`).then((r) => r.json()).then((d) => Number(d?.data?.pagination?.total_items) || 0).catch(() => 0) : Promise.resolve(0),
    ]).then(([wedding, watches]) => setExtraCounts({ wedding, watches }));
  }, [isOpen]); // eslint-disable-line

  // Browse tiles from real category depth. A zero count is hidden rather than printed.
  const browse = useMemo(() => {
    return GROUP_ORDER.map((label) => {
      const items = catalogue.filter((e) => e.group === label);
      const noun = label === "Wedding rings" ? "designs" : label === "Watches" ? "watches" : label === "Engagement rings" ? "rings" : "pieces";
      const short = label === "Engagement rings" ? "Engagement" : label === "Wedding rings" ? "Wedding" : label;
      const n = label === "Wedding rings" ? extraCounts.wedding : label === "Watches" ? extraCounts.watches : items.length;
      const image = label === "Wedding rings" ? "/images/Wedding.jpg" : label === "Watches" ? "/images/sample-watch.avif" : items.find((i) => i.image)?.image;
      return { label: short, count: n ? `${n.toLocaleString("en-GB")} ${noun}` : "", image, to: label === "Engagement rings" ? "/engagement-rings" : label === "Wedding rings" ? "/wedding" : label === "Watches" ? "/watches" : "/jewellery" };
    });
  }, [catalogue, extraCounts]);

  const total = matches.length + guideMatches.length;

  // Every match must be reachable (client tracker, Dec 2026): each group opens on one row,
  // "Show all" opens that group, and "See all results" opens every group, right here.
  const ROW = isMobile ? 4 : 5;
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [allOpen, setAllOpen] = useState(false);
  useEffect(() => { setOpenGroups({}); setAllOpen(false); }, [q]);
  const shownOf = (items: Entry[], label: string) => (allOpen || openGroups[label] ? items : items.slice(0, ROW));
  const hasHidden = groups.some((g) => g.items.length > ROW) && !allOpen;
  const idle = !q;
  const noResults = !!q && total === 0 && catalogue.length > 0; // not while the catalogue is still arriving

  const pushRecent = (val: string) => {
    const v = val.trim();
    if (!v) return;
    const next = [v, ...recents.filter((r) => r.toLowerCase() !== v.toLowerCase())].slice(0, 4);
    setRecents(next);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch {}
  };

  const go = (to: string) => { onClose(); navigate(to); };
  // "See all results" opens every group in place, so all matching pieces can be scrolled
  // through. (It used to jump to one category page, which dropped the search itself.)
  const seeAll = () => {
    pushRecent(query);
    setAllOpen(true);
  };

  // Metal intent parsed from the (corrected) query — drives both the thumbnail shown and
  // the metal pre-selected on the product page.
  const detected = useMemo(() => detectMetal(correction.text || q), [correction, q]);
  const hasMetal = !!(detected.metalId || detected.base);

  // Thumbnail: when the query names a gold colour, show that colour's render (prefer the
  // metal-preview shot) instead of the default; otherwise the product's default image.
  const imageFor = (e: Entry): string | undefined => {
    if (detected.metalId && e.images?.length) {
      const pool = e.images.filter((im) => im.metalId === detected.metalId);
      if (pool.length) return (pool.find((im) => im.preview) || pool[0]).url;
    }
    return e.image;
  };

  // Link: carry the metal choice to engagement PDPs so the ring opens already switched to
  // the searched metal (and karat, when given). Other groups just open normally.
  const linkFor = (e: Entry): string => {
    if (hasMetal && e.group === "Engagement rings") {
      const sp = new URLSearchParams();
      if (detected.base) sp.set("metal", detected.base);
      else if (detected.colour) { sp.set("metal", detected.colour); if (detected.karat) sp.set("karat", detected.karat); }
      const qs = sp.toString();
      return qs ? `${e.to}?${qs}` : e.to;
    }
    return e.to;
  };

  // Warm the detail endpoint on hover so the click into a product feels instant.
  const prefetched = useRef<Set<string>>(new Set());
  const prefetch = (slug: string) => {
    if (!slug || prefetched.current.has(slug)) return;
    prefetched.current.add(slug);
    fetch(`${API_BASE_URL}/products/${slug}`).catch(() => {});
  };

  // Graceful image fallback: the CDN occasionally 5xx's a cold image; retry once without the
  // cache-busting query, then hide the broken tile so no empty box is left.
  const onImgError = (ev: React.SyntheticEvent<HTMLImageElement>) => {
    const img = ev.currentTarget;
    if (!img.dataset.retry && /\?/.test(img.src)) { img.dataset.retry = "1"; img.src = img.src.split("?")[0]; return; }
    if (!img.dataset.retry) { img.dataset.retry = "1"; img.src = img.src + (img.src.includes("?") ? "&" : "?") + "r=1"; return; }
    img.style.visibility = "hidden";
  };

  if (!isOpen) return null;

  // ————— Shared inner blocks —————
  const InputRow = (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", alignItems: "center", gap: 20, padding: isMobile ? "18px 20px 16px" : "26px clamp(24px, 3vw, 52px) 22px" }}>
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && total > 0) seeAll(); }}
        placeholder="Search rings, stones, or a name"
        style={{ width: "100%", padding: 0, fontFamily: FONT_DISPLAY, fontSize: isMobile ? 27 : "clamp(28px, 3vw, 44px)", letterSpacing: "0.01em", color: T.ink, background: "transparent", border: 0, outline: "none" }}
      />
      <button type="button" onClick={onClose} style={{ cursor: "pointer", background: "transparent", border: 0, fontFamily: FONT_BODY, fontSize: 10.5, letterSpacing: "0.14em", textTransform: "uppercase", color: M2 }}>Close</button>
    </div>
  );

  const IdleBlock = (
    <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "minmax(0, 0.85fr) minmax(0, 1.15fr)", gap: isMobile ? 32 : "clamp(32px, 4vw, 72px)", padding: isMobile ? "24px 20px 40px" : "32px clamp(24px, 3vw, 52px) 44px" }}>
      <div>
        {recents.length > 0 && (
          <>
            <div style={{ fontSize: 10, letterSpacing: "0.16em", textTransform: "uppercase", color: M2, marginBottom: 16 }}>Recent</div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 2, marginBottom: 32 }}>
              {recents.map((r) => (
                <button key={r} type="button" onClick={() => setQuery(r)} className="sov-recent" style={{ padding: "7px 0", cursor: "pointer", background: "transparent", border: 0, fontFamily: FONT_BODY, fontSize: 14, color: T.body }}>{r}</button>
              ))}
            </div>
          </>
        )}
        <div style={{ fontSize: 10, letterSpacing: "0.16em", textTransform: "uppercase", color: M2, marginBottom: 16 }}>Most asked for</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {POPULAR.map((p) => (
            <button key={p} type="button" onClick={() => setQuery(p.toLowerCase())} className="sov-chip" style={{ padding: "9px 14px", cursor: "pointer", background: "transparent", border: `1px solid ${T.line}`, fontFamily: FONT_BODY, fontSize: 12.5, color: T.text }}>{p}</button>
          ))}
        </div>
      </div>
      <div>
        <div style={{ fontSize: 10, letterSpacing: "0.16em", textTransform: "uppercase", color: M2, marginBottom: 16 }}>Browse</div>
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr 1fr" : "repeat(4, 1fr)", gap: 14 }}>
          {browse.map((b) => (
            <button key={b.label} type="button" onClick={() => go(b.to)} style={{ display: "block", textAlign: "left", background: "transparent", border: 0, padding: 0, cursor: "pointer", fontFamily: FONT_BODY }}>
              <div style={{ position: "relative", aspectRatio: "4 / 5", background: T.tint, overflow: "hidden" }}>
                {b.image && <img src={b.image.startsWith("/images/") ? b.image : getMediaUrl(b.image)} alt={b.label} onError={onImgError} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} loading="lazy" />}
              </div>
              <div style={{ fontSize: 13, marginTop: 12, color: T.ink }}>{b.label}</div>
              {b.count && <div style={{ fontSize: 12, color: M2, marginTop: 4 }}>{b.count}</div>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  const ResultsBlock = (
    <div style={{ padding: isMobile ? "22px 20px 40px" : "26px clamp(24px, 3vw, 52px) 40px" }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 20, marginBottom: 26 }}>
        <span style={{ fontSize: 12.5, color: T.muted }}>
          {correction.changed
            ? <>Showing results for <span style={{ color: T.ink }}>“{correction.text}”</span></>
            : <>{total === 1 ? "1 result" : `${total} results`} for “{query}”</>}
        </span>
        {!isMobile && hasHidden && <button type="button" onClick={seeAll} className="sov-seeall" data-seeall>See all results</button>}
      </div>

      {groups.map((g, gi) => (
        <div key={g.label} className="sov-group" style={{ marginBottom: 34, animationDelay: `${(gi * 0.04).toFixed(2)}s` }}>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 16, paddingBottom: 14, borderBottom: `1px solid ${T.rule}` }}>
            <span style={{ fontSize: 10.5, letterSpacing: "0.18em", textTransform: "uppercase", color: T.ink }}>{g.label}</span>
            <span style={{ fontSize: 11.5, color: M2 }}>{g.count}</span>
          </div>

          {isMobile ? (
            <div style={{ marginTop: 6 }}>
              {shownOf(g.items, g.label).map((it) => (
                <Link key={it.id} to={linkFor(it)} onClick={() => { prefetch(it.slug); onClose(); }} style={{ display: "grid", gridTemplateColumns: "64px 1fr", gap: 14, alignItems: "center", padding: "14px 0", borderBottom: `1px solid ${T.rule}` }}>
                  <div style={{ position: "relative", aspectRatio: "4 / 5", background: "#FBFAF7", overflow: "hidden" }}>
                    {imageFor(it) && <img src={getMediaUrl(imageFor(it)!)} alt={it.name} onError={onImgError} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", mixBlendMode: "multiply" }} loading="lazy" />}
                  </div>
                  <div>
                    <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
                      <span style={{ fontSize: 14 }}>{it.name}</span>
                      <span style={{ fontSize: 13, whiteSpace: "nowrap" }}>{money(it.price)}</span>
                    </div>
                    <div style={{ fontSize: 11.5, color: M2, marginTop: 4 }}>{it.spec}</div>
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: "clamp(12px, 1.6vw, 22px)", marginTop: 18 }}>
              {shownOf(g.items, g.label).map((it) => (
                <Link key={it.id} to={linkFor(it)} onClick={onClose} onMouseEnter={() => prefetch(it.slug)} style={{ display: "block" }}>
                  {/* height capped (not 4:5) so the name + price stay above the panel fold */}
                  <div style={{ position: "relative", height: "clamp(150px, 19vh, 210px)", background: "#FBFAF7", overflow: "hidden" }}>
                    {imageFor(it) && <img src={getMediaUrl(imageFor(it)!)} alt={it.name} onError={onImgError} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", mixBlendMode: "multiply" }} loading="lazy" />}
                  </div>
                  <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10, margin: "13px 0 5px" }}>
                    <span style={{ fontSize: 13.5 }}>{it.name}</span>
                    <span style={{ fontSize: 12.5, whiteSpace: "nowrap" }}>{money(it.price)}</span>
                  </div>
                  <div style={{ fontSize: 11.5, lineHeight: 1.5, color: M2 }}>{it.spec}</div>
                </Link>
              ))}
            </div>
          )}
          {g.items.length > ROW && !allOpen && !openGroups[g.label] && (
            <button type="button" className="sov-more" data-groupmore onClick={() => setOpenGroups((o) => ({ ...o, [g.label]: true }))}>
              Show all {g.items.length} {g.label === "Jewellery" ? "jewellery pieces" : g.label.toLowerCase()}
            </button>
          )}
        </div>
      ))}

      {guideMatches.length > 0 && (
        <div>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 16, paddingBottom: 14, borderBottom: `1px solid ${T.rule}` }}>
            <span style={{ fontSize: 10.5, letterSpacing: "0.18em", textTransform: "uppercase", color: T.ink }}>Guides &amp; journal</span>
            <span style={{ fontSize: 11.5, color: M2 }}>{guideMatches.length === 1 ? "1 article" : `${guideMatches.length} articles`}</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: "0 clamp(24px, 3vw, 48px)" }}>
            {guideMatches.map((g) => (
              <Link key={g.title} to={g.to} onClick={onClose} style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 20, padding: "14px 0", borderBottom: `1px solid ${T.rule}` }}>
                <span style={{ fontSize: 13.5 }}>{g.title}</span>
                <span style={{ fontSize: 11, letterSpacing: "0.1em", textTransform: "uppercase", color: M2, whiteSpace: "nowrap" }}>{g.kind}</span>
              </Link>
            ))}
          </div>
        </div>
      )}

      {isMobile && hasHidden && (
        <button type="button" onClick={seeAll} data-seeall style={{ width: "100%", marginTop: 26, padding: "15px 0", background: T.ink, color: T.paper, border: 0, cursor: "pointer", fontFamily: FONT_BODY, fontSize: 11, letterSpacing: "0.16em", textTransform: "uppercase" }}>See all results</button>
      )}
    </div>
  );

  const NoResultsBlock = (
    <div style={{ padding: isMobile ? "48px 20px 56px" : "56px clamp(24px, 3vw, 52px) 60px", textAlign: "center" }}>
      <div style={{ fontFamily: FONT_DISPLAY, fontSize: "clamp(26px, 2.6vw, 36px)", marginBottom: 14 }}>Nothing matches “{query}”.</div>
      <p style={{ margin: "0 auto 26px", maxWidth: "44ch", fontSize: 14, lineHeight: 1.7, color: T.muted }}>We hold no stock, so everything is made to order — if you can describe it, we can probably make it.</p>
      <div style={{ display: "flex", justifyContent: "center", flexWrap: "wrap", gap: 10 }}>
        <button type="button" onClick={() => go("/bespoke-design")} style={{ padding: "14px 26px", background: T.ink, color: T.paper, border: 0, cursor: "pointer", fontFamily: FONT_BODY, fontSize: 10.5, letterSpacing: "0.16em", textTransform: "uppercase" }}>Commission it</button>
        <button type="button" onClick={() => go("/contact")} style={{ padding: "14px 26px", background: "transparent", border: `1px solid ${T.ink}`, cursor: "pointer", fontFamily: FONT_BODY, fontSize: 10.5, letterSpacing: "0.16em", textTransform: "uppercase", color: T.ink }}>Ask the workshop</button>
      </div>
    </div>
  );

  const styleTag = (
    <style>{`
      .sov-recent:hover { text-decoration: underline; text-decoration-color: ${T.gold}; text-underline-offset: 5px; }
      .sov-chip:hover { border-color: ${T.ink} !important; color: ${T.ink} !important; }
      .sov-seeall { font-size: 10.5px; letter-spacing: 0.12em; text-transform: uppercase; padding-bottom: 4px; border-bottom: 1px solid ${T.line}; color: ${T.text}; background: transparent; border-top: 0; border-left: 0; border-right: 0; cursor: pointer; font-family: ${FONT_BODY}; transition: color 0.25s ease, border-color 0.25s ease; }
      .sov-seeall:hover { border-color: ${T.gold}; }
      .sov-body { scrollbar-width: thin; scrollbar-color: ${T.line} transparent; overscroll-behavior: contain; }
      .sov-more { display: block; margin: 18px 0 0; padding: 0 0 4px; font-size: 10.5px; letter-spacing: 0.12em; text-transform: uppercase; color: ${T.text}; background: transparent; border: 0; border-bottom: 1px solid ${T.line}; cursor: pointer; font-family: ${FONT_BODY}; transition: border-color 0.25s ease; }
      .sov-more:hover { border-color: ${T.gold}; }
      .sov-group { animation: sovRowIn 0.3s cubic-bezier(0.22,1,0.36,1) both; }
      @keyframes sovRowIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
      @keyframes sovPanelDown { from { opacity: 0; transform: translateY(-14px); } to { opacity: 1; transform: none; } }
      @keyframes sovFullIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
      @media (prefers-reduced-motion: reduce) { .sov-panel, .sov-full, .sov-group { animation: none !important; } }
    `}</style>
  );

  // ————— Mobile: full-screen —————
  if (isMobile) {
    return (
      <div className="sov-full" style={{ position: "fixed", inset: 0, zIndex: 95, background: T.paper, fontFamily: FONT_BODY, display: "flex", flexDirection: "column", animation: "sovFullIn 0.3s cubic-bezier(0.22,1,0.36,1) both" }}>
        {styleTag}
        <div style={{ flex: "none", borderBottom: `1px solid ${T.rule}` }}>{InputRow}</div>
        <div className="sov-body" style={{ flex: 1, overflowY: "auto" }}>
          {idle ? IdleBlock : noResults ? NoResultsBlock : ResultsBlock}
        </div>
      </div>
    );
  }

  // ————— Desktop: drop panel + scrim —————
  return (
    <>
      {styleTag}
      <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 55, background: "rgba(20,18,15,0.34)", backdropFilter: "blur(3px)", WebkitBackdropFilter: "blur(3px)", animation: "sovRowIn 0.3s ease both" }} />
      <div className="sov-panel" style={{ position: "fixed", top: topOffset, left: 0, right: 0, zIndex: 58, background: T.paper, borderTop: `1px solid ${T.rule}`, borderBottom: `1px solid ${T.rule}`, boxShadow: "0 24px 48px -32px rgba(28,26,23,0.28)", animation: "sovPanelDown 0.3s cubic-bezier(0.22,1,0.36,1) both" }}>
        {InputRow}
        <div className="sov-body" style={{ maxHeight: `calc(100vh - ${topOffset + 110}px)`, overflowY: "auto", borderTop: `1px solid ${T.rule}` }}>
          {idle ? IdleBlock : noResults ? NoResultsBlock : ResultsBlock}
        </div>
      </div>
    </>
  );
};

export default SearchOverlayV2;
