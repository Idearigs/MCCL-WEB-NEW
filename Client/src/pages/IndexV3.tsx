import React, { useEffect } from "react";
import NavigationV2 from "../components/home-v2/NavigationV2";
import MainContentV3 from "../components/home-v2/MainContentV3";
import FooterV2 from "../components/home-v2/FooterV2";

// New homepage preview (client's Phase 1 wireframe, Dec 2026), at /new-home for sign-off.
// Not linked from the site and not indexed (seo/server.mjs NOINDEX). The live homepage is pages/Index.tsx.
//
// Revision 2 (client spec, 28 Dec 2026), scoped to this page only until it is approved:
// Cormorant Garamond for all text and the wordmark (the client's named font), soft rounded corners on every image,
// and a compact header that is transparent over the banner and white once scrolled.
const V3_STYLE = `
  html.v3-page {
    --v2-font-display: 'Cormorant Garamond', Georgia, serif;
    --v2-font-body: 'Cormorant Garamond', Georgia, serif;
    --v2-font-logo: 'Cormorant Garamond', Georgia, serif;
    /* Cormorant has a small x-height: size it up so body text reads like the old sans at the same px */
    font-size-adjust: 0.47;
  }
  html.v3-page body { font-weight: 500; }
  html.v3-page img, html.v3-page video { border-radius: 8px; }
  html.v3-page #top img, html.v3-page #top video { border-radius: 0; }
`;

const IndexV3 = (): JSX.Element => {
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("v3-page");
    return () => { root.classList.remove("v3-page"); };
  }, []);

  return (
    <div className="flex flex-col w-full min-h-screen" style={{ background: "#FFFEFD" }}>
      <style>{V3_STYLE}</style>
      <NavigationV2 layout="centred" />
      <main id="main"><MainContentV3 /></main>
      <FooterV2 heritage />
    </div>
  );
};

export default IndexV3;
