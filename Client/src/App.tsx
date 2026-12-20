import { Suspense, lazy } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import ScrollToTop from "./components/ScrollToTop";
import CookieConsentV2 from "./components/CookieConsentV2";
import SiteChat from "./components/SiteChat";
import ReturnToCheckout from "./components/home-v2/ReturnToCheckout";
import { CartProvider } from "./contexts/CartContext";
import { UserAuthProvider } from "./contexts/UserAuthContext";
import { FavoritesProvider } from "./contexts/FavoritesContext";
import { usePixelPageView } from "./hooks/usePixelPageView";
import { ListingVisit } from "./hooks/useListingState";
import { WATCHES_ENABLED } from "./config/features";

// ── Eagerly loaded (tiny files or needed immediately) ──────────────────────
import Index from "./pages/Index";
import NotFound from "./pages/NotFound";
import MaintenancePage from "./pages/MaintenancePage";

// ── Lazily loaded pages (split into separate chunks) ──────────────────────
const Jewellery         = lazy(() => import("./pages/JewelleryAllV2"));
// New homepage preview for client sign-off (not linked, not indexed)
const IndexV3           = lazy(() => import("./pages/IndexV3"));
const Watches           = lazy(() => import("./pages/WatchesV2"));
const Cart              = lazy(() => import("./pages/CartV2"));
const Checkout          = lazy(() => import("./pages/CheckoutV2"));
const ThankYou          = lazy(() => import("./pages/ThankYouV2"));

// Watch brands
const Roamer            = lazy(() => import("./pages/WatchBrandV2"));
const Briston           = lazy(() => import("./pages/WatchBrandV2"));
const Festina           = lazy(() => import("./pages/WatchBrandV2"));
const WatchCollection   = lazy(() => import("./pages/CollectionV2"));

// Jewellery categories
const Rings             = lazy(() => import("./pages/RingsV2"));
const EngagementRings   = lazy(() => import("./pages/EngagementRingsV2"));
// Wedding rings — 12th handoff configurator (listing + PDP). Real-data versions
// preserved at WeddingRingsV2 / WeddingRingDetail; repoint here to revert.
const WeddingRings      = lazy(() => import("./pages/WeddingListingV2"));
const JewelleryListing  = lazy(() => import("./pages/JewelleryListingV2"));

// Product detail pages (heaviest pages — always lazy)
const ProductDetail     = lazy(() => import("./pages/ProductDetail"));
const ProductDetailV2    = lazy(() => import("./pages/ProductDetailV2"));
const WatchDetail       = lazy(() => import("./pages/WatchDetailV2"));
const WeddingRingDetail = lazy(() => import("./pages/WeddingRingDetail"));

// Info / account pages
const Contact           = lazy(() => import("./pages/ContactV2"));
const ShareExperience   = lazy(() => import("./pages/ShareExperienceV2"));
const OurStory          = lazy(() => import("./pages/OurStoryV2"));
const BespokeDesign     = lazy(() => import("./pages/BespokeDesignV2"));
const CustomerService   = lazy(() => import("./pages/CustomerService"));
const InfoPage          = lazy(() => import("./pages/InfoPageV2"));
const Services          = lazy(() => import("./pages/ServicesV2"));
const Favorites         = lazy(() => import("./pages/Favorites"));
const Account           = lazy(() => import("./pages/AccountV2"));
const Orders            = lazy(() => import("./pages/Orders"));
const OrderDetail       = lazy(() => import("./pages/OrderDetail"));
const VerifyEmail       = lazy(() => import("./pages/VerifyEmail"));
const AuthCallback      = lazy(() => import("./pages/AuthCallback"));

// Admin (largest chunk — always lazy)
const AdminApp          = lazy(() => import("./admin/AdminApp"));
const SecureViewing     = lazy(() => import("./pages/SecureViewingV2"));
const SecureViewingAdmin = lazy(() => import("./pages/SecureViewingAdmin"));

// Test/tool pages — served only within /admin/* (protected by admin auth)

// ── Loading fallback ───────────────────────────────────────────────────────
const PageLoader = () => (
  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh' }}>
    <div style={{ width: 32, height: 32, border: '2px solid #e5e7eb', borderTopColor: '#374151', borderRadius: '50%', animation: 'spin 0.7s linear infinite' }} />
    <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
  </div>
);

// Toast messages (used by a few older components); their code loads alongside, not inside, the first bundle.
const Toaster = lazy(() => import("@/components/ui/toaster").then(m => ({ default: m.Toaster })));

const PixelPageViewTracker = () => {
  usePixelPageView();
  return null;
};

const MAINTENANCE_MODE = false;
const PREVIEW_TOKEN = 'mcc2026';

const AppRoutes = () => {
  // Persist preview access via localStorage so client can navigate freely
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    if (params.get('preview') === PREVIEW_TOKEN) {
      localStorage.setItem('preview_bypass', 'true');
    }
  }
  const hasPreviewAccess = typeof window !== 'undefined' && localStorage.getItem('preview_bypass') === 'true';

  if (MAINTENANCE_MODE && !hasPreviewAccess) {
    return (
      <Routes>
        <Route path="/admin/*" element={<AdminApp />} />
        <Route path="/secure-viewing" element={<SecureViewing />} />
        <Route path="/secure-viewing/admin" element={<SecureViewingAdmin />} />
        <Route path="*" element={<MaintenancePage />} />
      </Routes>
    );
  }

  return (
    <Routes>
      {/* Home — eager */}
      <Route path="/" element={<Index />} />
      <Route path="/new-home" element={<IndexV3 />} />

      {/* Shop */}
      <Route path="/products" element={<Navigate to="/jewellery" replace />} />
      <Route path="/cart" element={<Cart />} />
      <Route path="/checkout" element={<Checkout />} />
      <Route path="/thank-you" element={<ThankYou />} />

      {/* Jewellery. Product listings sit in <ListingVisit> so that Back from a product brings
          back that visit's filters, sort, products shown and scroll (hooks/useListingState.ts). */}
      <Route path="/jewellery" element={<ListingVisit><Jewellery /></ListingVisit>} />
      <Route path="/rings" element={<ListingVisit><Rings /></ListingVisit>} />
      <Route path="/engagement-rings" element={<ListingVisit><EngagementRings /></ListingVisit>} />
      <Route path="/wedding-rings" element={<ListingVisit><WeddingRings /></ListingVisit>} />
      <Route path="/wedding" element={<ListingVisit><WeddingRings /></ListingVisit>} />
      <Route path="/earrings" element={<ListingVisit><JewelleryListing category="earrings" /></ListingVisit>} />
      <Route path="/pendants" element={<ListingVisit><JewelleryListing category="pendants" /></ListingVisit>} />
      {/* Every necklace is a pendant: one page (/pendants). Product pages stay at /necklaces/:productId. */}
      <Route path="/necklaces" element={<Navigate to="/pendants" replace />} />
      <Route path="/bracelets" element={<ListingVisit><JewelleryListing category="bracelets" /></ListingVisit>} />

      {/* Watches: switched off for now (see config/features.ts); every watch URL goes home. */}
      {WATCHES_ENABLED ? (
        <>
          <Route path="/watches" element={<ListingVisit><Watches /></ListingVisit>} />
          <Route path="/roamer" element={<ListingVisit><Roamer /></ListingVisit>} />
          <Route path="/briston" element={<ListingVisit><Briston /></ListingVisit>} />
          <Route path="/festina" element={<ListingVisit><Festina /></ListingVisit>} />
          <Route path="/festina-watches" element={<Navigate to="/festina" replace />} />
          <Route path="/briston-watches" element={<Navigate to="/briston" replace />} />
          <Route path="/roamer-watches" element={<Navigate to="/roamer" replace />} />
          <Route path="/collections/festina-classic-collection" element={<Navigate to="/festina" replace />} />
          <Route path="/collections/briston-heritage-collection" element={<Navigate to="/briston" replace />} />
          <Route path="/collections/roamer-swiss-tradition" element={<Navigate to="/roamer" replace />} />
          <Route path="/collections/:collectionSlug" element={<ListingVisit><WatchCollection /></ListingVisit>} />
        </>
      ) : (
        <>
          {["/watches", "/watches/*", "/roamer", "/briston", "/festina", "/festina-watches", "/briston-watches", "/roamer-watches", "/collections/*"].map(p => (
            <Route key={p} path={p} element={<Navigate to="/" replace />} />
          ))}
        </>
      )}

      {/* Product detail pages */}
      <Route path="/engagement-rings/:productId" element={<ProductDetailV2 />} />
      <Route path="/wedding-rings/:productId" element={<WeddingRingDetail />} />
      <Route path="/wedding/:productId" element={<WeddingRingDetail />} />
      <Route path="/rings/:productId" element={<ProductDetailV2 />} />
      <Route path="/earrings/:productId" element={<ProductDetailV2 />} />
      <Route path="/necklaces/:productId" element={<ProductDetailV2 />} />
      <Route path="/bracelets/:productId" element={<ProductDetailV2 />} />
      <Route path="/jewellery/:productId" element={<ProductDetailV2 />} />
      {WATCHES_ENABLED && <Route path="/watches/:productId" element={<WatchDetail />} />}
      <Route path="/diamonds/:productId" element={<ProductDetail />} />
      <Route path="/product/:productId" element={<ProductDetailV2 />} />

      {/* Info */}
      <Route path="/contact" element={<Contact />} />
      <Route path="/share-your-experience" element={<ShareExperience />} />
      {/* In-shop ID check before a piece leaves the cabinet (QR at the counter) + PIN owner panel */}
      <Route path="/secure-viewing" element={<SecureViewing />} />
      <Route path="/secure-viewing/admin" element={<SecureViewingAdmin />} />
      <Route path="/our-story" element={<OurStory />} />
      <Route path="/bespoke-design" element={<BespokeDesign />} />
      {/* Old portfolio page removed — redirect to the Bespoke page (which holds the commissioned portfolio) */}
      <Route path="/portfolio" element={<Navigate to="/bespoke-design" replace />} />
      <Route path="/customer-service" element={<CustomerService />} />
      <Route path="/visit-us" element={<InfoPage slug="visit-us" />} />
      <Route path="/trust-guarantees" element={<InfoPage slug="guarantees" />} />

      {/* Informational, legal & guide pages — content from Website Essentials (InfoPageV2) */}
      <Route path="/privacy" element={<InfoPage slug="privacy" />} />
      <Route path="/terms" element={<InfoPage slug="terms" />} />
      <Route path="/cookies" element={<InfoPage slug="cookies" />} />
      <Route path="/delivery" element={<InfoPage slug="delivery" />} />
      <Route path="/returns" element={<InfoPage slug="returns" />} />
      <Route path="/warranty" element={<InfoPage slug="warranty" />} />
      <Route path="/services" element={<Services />} />
      <Route path="/services/:slug" element={<Services />} />
      <Route path="/repairs" element={<InfoPage slug="repairs" />} />
      <Route path="/book-appointment" element={<InfoPage slug="book-appointment" />} />
      <Route path="/sustainability" element={<InfoPage slug="sustainability" />} />
      <Route path="/certificate-of-authenticity" element={<InfoPage slug="certificate-of-authenticity" />} />
      <Route path="/certificates" element={<InfoPage slug="certificate-of-authenticity" />} />
      <Route path="/faqs" element={<InfoPage slug="faqs" />} />
      <Route path="/ring-size-guide" element={<InfoPage slug="ring-size-guide" />} />
      <Route path="/size-guide" element={<InfoPage slug="ring-size-guide" />} />
      <Route path="/diamond-guide" element={<InfoPage slug="diamond-guide" />} />
      <Route path="/gemstone-guide" element={<InfoPage slug="gemstone-guide" />} />
      <Route path="/birthstone-guide" element={<InfoPage slug="birthstone-guide" />} />
      <Route path="/hallmark-guide" element={<InfoPage slug="hallmark-guide" />} />
      <Route path="/jewellery-care" element={<InfoPage slug="jewellery-care" />} />
      <Route path="/care" element={<InfoPage slug="jewellery-care" />} />

      {/* Account */}
      <Route path="/favorites" element={<Favorites />} />
      <Route path="/account" element={<Account />} />
      <Route path="/orders" element={<Orders />} />
      <Route path="/orders/:orderId" element={<OrderDetail />} />
      <Route path="/verify-email" element={<VerifyEmail />} />
      <Route path="/auth/callback" element={<AuthCallback />} />

      {/* Admin */}
      <Route path="/admin/*" element={<AdminApp />} />

      {/* Testing */}
      {/* Test pages moved to /admin/tools/nivoda and /admin/tools/ring-pricing */}

      <Route path="*" element={<NotFound />} />
    </Routes>
  );
};

const App = () => (
  <>
      <UserAuthProvider>
        <FavoritesProvider>
          <CartProvider>
            <Suspense fallback={null}><Toaster /></Suspense>
            <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
              <ScrollToTop />
              <CookieConsentV2 />
              <PixelPageViewTracker />
              <ReturnToCheckout />
              <Suspense fallback={<PageLoader />}>
                <AppRoutes />
              </Suspense>
              <SiteChat />
            </BrowserRouter>
          </CartProvider>
        </FavoritesProvider>
      </UserAuthProvider>
  </>
);

export default App;
