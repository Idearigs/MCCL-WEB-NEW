/**
 * Facets for ready-to-ship (live stock) rings, read from their names.
 * Stock rings carry no admin tags, so without this they never matched a Style, Stone or Metal
 * filter. Their names follow one pattern ("Sapphire Halo Ring in 18ct Yellow Gold"), so the facets
 * are read from the name; the option names match /filters/* exactly.
 * Used by the All rings and Engagement rings listings.
 */

export const LIVE = "Ready to ship";
export const ORDER = "Made to order";

export const facetsFromName = (name: string) => {
  const t = name.toLowerCase();
  const hit = (pairs: [RegExp, string][]) => pairs.filter(([re]) => re.test(t)).map(([, v]) => v);
  const metals = hit([[/yellow gold/, "Yellow Gold"], [/white gold/, "White Gold"], [/(rose|red) gold/, "Rose Gold"], [/platinum/, "Platinum"], [/silver/, "Silver"]]);
  const gems = hit([[/yellow diamond/, "Yellow Diamond"], [/black diamond/, "Black Diamond"], [/lab[- ](grown )?diamond/, "Lab Grown Diamond"],
    [/sapphire/, "Sapphire"], [/ruby/, "Ruby"], [/emerald(?! cut)/, "Emerald"], [/aquamarine/, "Aquamarine"], [/tanzanite/, "Tanzanite"], [/amethyst/, "Amethyst"],
    [/topaz/, "Topaz"], [/morganite/, "Morganite"], [/peridot/, "Peridot"], [/tourmaline/, "Tourmaline"], [/zircon/, "Zircon"], [/spinel/, "Spinel"]]);
  if (/diamond/.test(t.replace(/(yellow|black|lab[- ](grown )?) ?diamond/g, "")) && !gems.some(g => /Diamond/.test(g))) gems.push("Natural Diamond");
  const styles = hit([[/solitaire/, "Solitaire"], [/shoulder/, "Shoulder Set"], [/hidden halo/, "Hidden Halo"], [/(?<!hidden )halo/, "Halo"],
    [/trilogy|three[- ]stone/, "Trilogy"], [/bezel|rub[- ]over/, "Bezel"], [/vintage/, "Vintage"], [/cluster/, "Cluster"], [/five[- ]stone|5[- ]stone/, "5 Stones"],
    [/contemporary|modern/, "Modern/Contemporary"], [/cross ?over/, "Cross Over"]]);
  return { metals, gems, styles };
};

/**
 * Whether a ready-to-ship ring belongs on the Engagement rings page: a stone set in an
 * engagement style (solitaire, halo, trilogy, cluster…). Eternity rings, channel-set and plain
 * bands are wedding or dress rings and stay on All rings only.
 */
export const isEngagementStyle = (name: string): boolean => {
  const t = name.toLowerCase();
  if (/eternity|band|channel/.test(t)) return false;
  if (!/solitaire|halo|trilogy|three[- ]stone|shoulder|cluster|vintage|cross ?over|contemporary|modern|bezel|rub[- ]over|five[- ]stone|toi/.test(t)) return false;
  const stone = t.replace(/\bin\b.*/, "");
  return /diamond|sapphire|ruby|emerald|aquamarine|tanzanite|amethyst|topaz|morganite|peridot|tourmaline|zircon|spinel|opal|quartz|garnet|moissanite|padparadscha/.test(stone);
};
