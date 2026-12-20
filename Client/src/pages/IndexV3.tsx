import React from "react";
import NavigationV2 from "../components/home-v2/NavigationV2";
import MainContentV3 from "../components/home-v2/MainContentV3";
import FooterV2 from "../components/home-v2/FooterV2";

// New homepage preview (client's Phase 1 wireframe, Dec 2026), at /new-home for sign-off.
// Not linked from the site and not indexed (seo/server.mjs NOINDEX). The live homepage is pages/Index.tsx.
const IndexV3 = (): JSX.Element => (
  <div className="flex flex-col w-full min-h-screen" style={{ background: "#FFFEFD" }}>
    <NavigationV2 solid layout="centred" />
    <main id="main" style={{ paddingTop: "var(--v2nav-h, 150px)" }}><MainContentV3 /></main>
    <FooterV2 heritage />
  </div>
);

export default IndexV3;
