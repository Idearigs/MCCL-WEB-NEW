import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

// The site places the scroll itself: every page opens at the top, and the product listings move a
// returning customer (browser Back / Forward) down to where they were once their products have
// loaded (hooks/useListingState.ts). The browser's own restore, made before the page has drawn,
// would only fight that.
if (typeof window !== 'undefined' && 'scrollRestoration' in window.history) {
  window.history.scrollRestoration = 'manual';
}

export default function ScrollToTop() {
  const { pathname } = useLocation();

  useEffect(() => {
    // Scroll to the top of the page when the route changes
    window.scrollTo(0, 0);
  }, [pathname]);

  return null;
}
