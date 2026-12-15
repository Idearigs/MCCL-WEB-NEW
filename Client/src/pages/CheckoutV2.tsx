import React, { useState, useEffect, useRef } from "react";
import { loadStripe } from "@stripe/stripe-js";
import { Elements, CardElement, PaymentRequestButtonElement, useStripe, useElements } from "@stripe/react-stripe-js";
import { useCart } from "../contexts/CartContext";
import { useUserAuth } from "../contexts/UserAuthContext";
import { useNavigate, Link } from "react-router-dom";
import CheckoutAuthModal from "../components/CheckoutAuthModal";
import { trackInitiateCheckout, trackPurchase } from "../services/pixelService";
import { getMediaUrl } from "../config/api";
import { T, FONT_DISPLAY, FONT_LOGO, FONT_BODY } from "../components/home-v2/tokens";
import { GROUND, TILE } from "../components/home-v2/listingShared";
import PaymentBadges from "../components/PaymentBadges";
import { ArrowRight, Gift, Lock, MapPin, PenLine, Phone, ShieldCheck, Truck, User } from "lucide-react";

/**
 * Checkout, reassurance redesign (Dec 2026, client reference "checkout.jpg"). A stripped header,
 * a strip of delivery promises, a five-stage progress bar, guest checkout as the obvious default
 * in step 1 (with a separate log-in for returning customers), four numbered steps that open one
 * at a time and fold to a one-line summary when done, and a right column holding the order
 * summary above a packaging photo with the delivery reassurances and how to reach us.
 *
 * Earlier: checkout, light redesign (Nov 2026). A stripped header, four numbered steps that open
 * one at a time and fold to a one-line summary when done, boxed fields with visible labels, and
 * the order summary on the page's one sand panel.
 *
 * ALL Stripe / order / pixel logic is preserved verbatim from the previous version; only the
 * presentation changed, plus two small behaviours:
 *   1. "Continue" now checks the step's own fields (same rules the payment button already
 *      applied at the very end) and says what is missing there and then.
 *   2. Every step body stays mounted and is shown or hidden by the step's data-state, so
 *      typed details and the card field survive stepping back.
 * Original at pages/Checkout.original.tsx.
 */

// Initialize Stripe promise at module level - only if key is available
const stripeKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY;
const stripePromise = stripeKey ? loadStripe(stripeKey) : null;

// Helper function to parse price from string or number
const getPriceAsNumber = (price: string | number): number => {
  if (typeof price === "number") return price;
  return parseFloat(price.replace("£", "").replace(",", ""));
};

const money = (n: number): string => `£${Math.round(n).toLocaleString("en-GB")}`;
// Display only: "Clubmaster Classic - Chrono - Black" reads "Clubmaster Classic, Chrono, Black".
const tidy = (n: string): string => (n || "").replace(/\s+-\s+/g, ", ");

// Delivery + payment options (placeholder pricing — replace before launch)
const DELIVERY_OPTIONS = [
  { id: "courier", name: "Insured courier", note: "Signed for. Made-to-order pieces take up to 6 weeks", price: 0 },
  { id: "collect", name: "Collect in person", note: "From our Beeston showroom", price: 0 },
];
const PAYMENT_OPTIONS = [
  { id: "card", name: "Credit or debit card", note: "Visa, Mastercard, American Express" },
  { id: "transfer", name: "Bank transfer", note: "Arranged with us by telephone or email" },
];

// Shown under the order total. The returns line is reworded when the bag holds earrings.
const RETURNS_ASSURANCE = "30-day returns on ready-to-ship";
const ASSURANCES = [RETURNS_ASSURANCE, "1-year warranty against manufacturing faults", "Aftercare & servicing"];

// Earrings returns rule (Returns policy: earrings are excluded for hygiene reasons).
const HYGIENE_NOTE = "For hygiene reasons, earrings cannot be returned once the hygiene seal has been broken, unless they are faulty or not as described. Your statutory rights are unaffected.";
// Cart lines carry the product category from the product page; older bags and lines added from
// a saved list do not, so fall back to the product URL and the name.
const isEarring = (item: any): boolean =>
  /earring/i.test(item.category || "") || /^\/earrings\//i.test(item.productUrl || "") || /\bearrings?\b/i.test(item.name || "");

// The packaging photo in the reassurance panel. One place to swap it for a dedicated packaging shot.
// Currently: the McCulloch gift bag being handed over at the Beeston showroom counter.
const PACKAGING_IMAGE = {
  src: "/images/promise-section.jpg",
  alt: "A McCulloch gift bag being handed to a customer at our Beeston showroom",
  position: "50% 72%", // where the bag sits in the frame
  zoom: 1.6,           // crop in on the bag
};

// Every line below is taken from the Delivery page (content/infoPages.ts) or is how the site works.
const STRIP = [
  { Icon: ShieldCheck, long: "Secure checkout", short: "Secure checkout" },
  { Icon: Truck, long: "Complimentary insured & tracked UK delivery", short: "Free insured UK delivery" },
  { Icon: Gift, long: "Carefully inspected & packaged", short: "Carefully packaged" },
];
const CONFIDENCE = [
  { Icon: ShieldCheck, title: "Insured delivery", text: "UK deliveries travel by Royal Mail Special Delivery, a fully tracked and insured service." },
  { Icon: Truck, title: "Complimentary tracked UK delivery", text: "We send your Royal Mail tracking number by email or text as soon as your order is on its way." },
  { Icon: PenLine, title: "Signature on delivery", text: "A signature is normally required on arrival, for added peace of mind." },
  { Icon: Gift, title: "Carefully prepared & packaged", text: "Every order is carefully prepared, inspected and packaged before it leaves us." },
  { Icon: Lock, title: "Secure payment", text: "Card payments are encrypted and processed by Stripe. We never see or store your full card number." },
];
const PROGRESS = ["Contact details", "Delivery address", "Delivery method", "Payment", "Order confirmation"];
const SHOP = {
  tel: "0115 925 7552",
  telHref: "tel:01159257552",
  email: "has@mccullochjewellers.co.uk",
  hours: "Monday – Saturday, 9:30\u00a0am – 5:00\u00a0pm",
  closed: "Sunday closed",
  address: "7 The Square, Beeston, Nottingham NG9 2JG",
};


// Everything a paid order needs before any payment button may charge the customer.
// Shared by the card button and the Apple Pay / Google Pay button.
const countryCode = (c: string) => (c === "United Kingdom" ? "GB" : c === "United States" ? "US" : c === "Canada" ? "CA" : undefined);
const checkoutProblems = (f: any): string[] => {
  const errors: string[] = [];
  const blank = (v: any) => !v || String(v).trim() === "";
  if (blank(f.email)) errors.push("Email is required");
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) errors.push("Please enter a valid email address");
  if (blank(f.firstName)) errors.push("First name is required");
  if (blank(f.lastName)) errors.push("Last name is required");
  if (blank(f.address)) errors.push("Street address is required");
  if (blank(f.city)) errors.push("City is required");
  if (blank(f.postalCode)) errors.push("Postal code is required");
  else if (f.postalCode.trim().length < 3) errors.push("Postal code must be at least 3 characters");
  if (blank(f.phone)) errors.push("Phone number is required");
  else if (!/^[\d\s\-\+\(\)]+$/.test(f.phone)) errors.push("Please enter a valid phone number");
  if (blank(f.country) || f.country === "Country/Region") errors.push("Country is required");
  if (!f.cartItems || f.cartItems.length === 0) errors.push("Your cart is empty. Please add items before checkout.");
  return errors;
};

// ── Payment Form (Stripe) — logic unchanged, presentation restyled ──────────
const PaymentForm = ({
  email, firstName, lastName, address, apartment, city, postalCode, country, phone,
  total, cartItems, onSuccess, onError, isProcessing, setIsProcessing, cardElementOptions,
}: any) => {
  const stripe = useStripe();
  const elements = useElements();
  const [paymentRequest, setPaymentRequest] = useState<any>(null);

  // The wallet's "paymentmethod" handler below is registered once, so everything that
  // runs from it must read the form through this ref. A plain closure keeps the EMPTY
  // fields from the first render — that is how WTC-20261205-49446 lost its address.
  const latest = useRef<any>({});
  latest.current = { email, firstName, lastName, address, apartment, city, postalCode, country, phone, total, cartItems };

  const API_URL = import.meta.env.VITE_API_URL || "http://localhost:5000/api/v1";

  // Create the server-validated PaymentIntent for the current cart.
  const createIntent = async (): Promise<{ paymentIntentId: string; clientSecret: string }> => {
    const f = latest.current;
    const intentResponse = await fetch(`${API_URL}/payments/create-intent`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: f.total,
        currency: "gbp",
        description: `McCulloch Jewelry Purchase - ${f.cartItems.length} items`,
        customer: { name: `${f.firstName} ${f.lastName}`.trim(), email: f.email, phone: f.phone },
        shippingAddress: { street: f.address, apartment: f.apartment || undefined, city: f.city, postalCode: f.postalCode, country: f.country, phone: f.phone },
        cartItems: f.cartItems.map((item: any) => ({
          product_id: item.id.toString(),
          name: item.name,
          quantity: item.quantity,
          price: getPriceAsNumber(item.price),
          variant_id: item.variant_id || null,
          type: item.type || null,
          metal: item.metal || null,
          selectedOptions: item.selectedOptions || null,
        })),
      }),
    });
    if (!intentResponse.ok) {
      const error = await intentResponse.json();
      throw new Error(error.message || "Failed to create payment intent");
    }
    const intentData = await intentResponse.json();
    return intentData.data;
  };

  // Confirm the order in our backend once Stripe reports the payment succeeded.
  const confirmOrder = async (paymentIntentId: string, payerName?: string, payerEmail?: string) => {
    const f = latest.current;
    const confirmResponse = await fetch(`${API_URL}/payments/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentIntentId,
        customerEmail: f.email || payerEmail,
        customerName: `${f.firstName} ${f.lastName}`.trim() || payerName,
        customerPhone: f.phone,
        shippingAddress: { street: f.address, apartment: f.apartment || undefined, city: f.city, postalCode: f.postalCode, country: f.country, phone: f.phone },
        cartItems: f.cartItems.map((item: any) => ({
          product_id: item.id.toString(),
          name: item.name,
          quantity: item.quantity,
          price: getPriceAsNumber(item.price),
          variant_id: item.variant_id || null,
          type: item.type || null,
          selectedOptions: item.selectedOptions || null,
          metal: item.metal || null,
          diamondSize: (item as any).diamondSize || null,
          size: item.size || null,
          brand: item.brand || null,
          variant_name: item.variant_name || null,
          // Pass the cart image so the confirmation emails show the item thumbnail —
          // essential for wedding rings, which have no products-table image to fall back on.
          image: item.image || item.image_url || null,
        })),
      }),
    });
    if (!confirmResponse.ok) {
      const error = await confirmResponse.json();
      throw new Error(error.message || "Failed to confirm payment");
    }
    const confirmData = await confirmResponse.json();
    onSuccess(confirmData.data);
  };

  // ── Apple Pay / Google Pay (Payment Request Button) ──────────────────────
  // The button only appears on devices/browsers that support a wallet with a
  // saved card (Safari/iOS for Apple Pay, Chrome/Android for Google Pay). It
  // reuses the exact same server-validated PaymentIntent as the card form.
  useEffect(() => {
    if (!stripe || !total || total <= 0) return;
    const pr = stripe.paymentRequest({
      country: "GB",
      currency: "gbp",
      total: { label: "Andrew McCulloch Jewellers", amount: Math.round(total * 100) },
      requestPayerName: true,
      requestPayerEmail: true,
    });
    pr.canMakePayment().then((result) => { if (result) setPaymentRequest(pr); }).catch(() => {});

    pr.on("paymentmethod", async (ev: any) => {
      const problems = checkoutProblems(latest.current);
      if (problems.length) { ev.complete("fail"); onError(problems.join("\n")); return; }
      try {
        const { paymentIntentId, clientSecret } = await createIntent();
        const { paymentIntent, error: confirmError } = await stripe.confirmCardPayment(
          clientSecret, { payment_method: ev.paymentMethod.id }, { handleActions: false }
        );
        if (confirmError) { ev.complete("fail"); onError(confirmError.message || "Wallet payment failed"); return; }
        ev.complete("success");
        if (paymentIntent && paymentIntent.status === "requires_action") {
          const { error: actionError } = await stripe.confirmCardPayment(clientSecret);
          if (actionError) { onError(actionError.message || "Authentication failed"); return; }
        }
        setIsProcessing(true);
        await confirmOrder(paymentIntentId, ev.payerName, ev.payerEmail);
      } catch (err: any) {
        try { ev.complete("fail"); } catch { /* already completed */ }
        onError(err.message || "Wallet payment failed. Please try again.");
      } finally {
        setIsProcessing(false);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stripe, total]);

  const handlePayment = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!stripe || !elements) {
      onError("Stripe is not initialized. Please refresh the page.");
      return;
    }

    // Validation: the same checks the wallet button runs
    const errors = checkoutProblems(latest.current);

    if (errors.length > 0) {
      onError(errors.join("\n"));
      return;
    }

    setIsProcessing(true);

    try {
      // Step 1: Create the server-validated payment intent
      const { paymentIntentId, clientSecret } = await createIntent();

      // Step 2: Confirm payment with Stripe using CardElement
      const { paymentIntent, error: stripeError } = await stripe.confirmCardPayment(clientSecret, {
        payment_method: {
          card: elements.getElement(CardElement)!,
          billing_details: {
            name: `${firstName} ${lastName}`,
            email: email,
            address: {
              line1: address,
              line2: apartment || undefined,
              city: city,
              postal_code: postalCode,
              country: countryCode(country),
            },
          },
        },
      });

      if (stripeError) throw new Error(stripeError.message || "Card payment failed");
      if (paymentIntent?.status !== "succeeded") throw new Error(`Payment status: ${paymentIntent?.status}`);

      // Step 3: Confirm order in backend
      await confirmOrder(paymentIntentId);
    } catch (error: any) {
      console.error("Payment error:", error);
      onError(error.message || "Payment processing failed. Please try again.");
    } finally {
      setIsProcessing(false);
    }
  };


  return (
    <>
      {/* Apple Pay / Google Pay: only rendered on supported devices */}
      {paymentRequest && (
        <div style={{ marginBottom: 20 }}>
          <PaymentRequestButtonElement
            options={{ paymentRequest, style: { paymentRequestButton: { type: "default", theme: "dark", height: "52px" } } }}
            onClick={(event) => {
              const problems = checkoutProblems(latest.current);
              if (problems.length) { event.preventDefault(); onError(problems.join("\n")); }
            }}
          />
          <div className="co-or"><span />Or pay by card<span /></div>
        </div>
      )}

      <label className="co-label">Card details</label>
      <div className="co-card" data-cardbox>
        <CardElement options={cardElementOptions} />
      </div>

      <button
        onClick={handlePayment}
        disabled={isProcessing || !stripe || !elements || cartItems.length === 0}
        className="co-btn co-place"
        style={{ opacity: isProcessing || !stripe ? 0.7 : 1 }}
      >
        {isProcessing && <span className="co-spin" aria-hidden="true" />}
        <span>{isProcessing ? "Processing…" : `Place order · ${money(total)}`}</span>
      </button>
    </>
  );
};

// ── Main ────────────────────────────────────────────────────────────────────
const CheckoutV2 = (): JSX.Element => {
  const { cartItems, clearCart, removeItem } = useCart();
  const { user, isAuthenticated, isLoading } = useUserAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState("");
  const [keepUpdated, setKeepUpdated] = useState(true);
  const [country, setCountry] = useState("United Kingdom");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [address, setAddress] = useState("");
  const [apartment, setApartment] = useState("");
  const [city, setCity] = useState("");
  const [postalCode, setPostalCode] = useState("");
  const [phone, setPhone] = useState("");
  const [delivery, setDelivery] = useState("courier");
  const [payment, setPayment] = useState("card");

  // Payment state
  const [isProcessing, setIsProcessing] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [orderData, setOrderData] = useState<any>(null);

  // Auth modal
  const [showAuthModal, setShowAuthModal] = useState(false);

  // Accordion: which step is open, and how far the customer has progressed
  const STEP_LABELS = ["Contact details", "Delivery address", "Delivery method", "Payment"];
  const [activeStep, setActiveStep] = useState(0);
  const [reached, setReached] = useState(0);
  const [sumOpen, setSumOpen] = useState(false); // mobile summary bar
  const [stepError, setStepError] = useState(""); // what "Continue" found missing in the open step

  const initiateCheckoutFired = useRef(false);

  // Redirect to cart if empty
  useEffect(() => {
    if (cartItems.length === 0 && !successMessage) navigate("/cart");
  }, [cartItems.length, successMessage, navigate]);

  // Pre-fill from authenticated user
  useEffect(() => {
    if (!isLoading && isAuthenticated && user) {
      if (user.email && !email) setEmail(user.email);
      if (user.firstName && !firstName) setFirstName(user.firstName);
      if (user.lastName && !lastName) setLastName(user.lastName);
    }
  }, [isLoading, isAuthenticated]);

  // Facebook Pixel: InitiateCheckout
  useEffect(() => {
    if (cartItems.length > 0 && !initiateCheckoutFired.current) {
      const checkoutTotal = cartItems.reduce((t, item) => t + getPriceAsNumber(item.price) * item.quantity, 0);
      trackInitiateCheckout({
        content_ids: cartItems.map((item) => item.id.toString()),
        content_type: "product",
        value: checkoutTotal,
        currency: "GBP",
        num_items: cartItems.reduce((c, item) => c + item.quantity, 0),
        contents: cartItems.map((item) => ({ id: item.id.toString(), quantity: item.quantity, item_price: getPriceAsNumber(item.price) })),
      });
      initiateCheckoutFired.current = true;
    }
  }, [cartItems]);

  // ── Totals (per handoff: VAT-inclusive, delivery from selection) ──────────
  const subtotal = cartItems.reduce((t, item) => t + getPriceAsNumber(item.price) * item.quantity, 0);
  const deliveryCost = DELIVERY_OPTIONS.find((d) => d.id === delivery)?.price ?? 0;
  const total = subtotal + deliveryCost;
  const vat = Math.round(total - total / 1.2); // display-only, inclusive
  const pieces = cartItems.reduce((c, item) => c + item.quantity, 0);
  const hasEarrings = cartItems.some(isEarring);

  const handleSuccess = (data: any) => {
    setOrderData(data);
    setSuccessMessage(`Order confirmed! Order Number: ${data.orderNumber}`);

    trackPurchase({
      content_ids: cartItems.map((item) => item.id.toString()),
      content_type: "product",
      value: data.totalAmount || total,
      currency: "GBP",
      num_items: cartItems.reduce((c, item) => c + item.quantity, 0),
      contents: cartItems.map((item) => ({ id: item.id.toString(), quantity: item.quantity, item_price: getPriceAsNumber(item.price) })),
    });

    const orderItems = cartItems.map((item: any) => ({
      product_name: item.name,
      product_type: item.type || null,
      quantity: item.quantity,
      unit_price: getPriceAsNumber(item.price),
      total_price: getPriceAsNumber(item.price) * item.quantity,
      image: item.image || null,
      attributes: item.selectedOptions || { metal: item.metal, size: item.size, brand: item.brand, variant_name: item.variant_name },
    }));

    // Snapshot the delivery / payment choices for the confirmation page.
    const delOpt = DELIVERY_OPTIONS.find((d) => d.id === delivery)!;
    const payOpt = PAYMENT_OPTIONS.find((p) => p.id === payment)!;

    clearCart();

    setTimeout(() => {
      navigate("/thank-you", {
        state: {
          orderId: data.orderId,
          orderNumber: data.orderNumber,
          totalAmount: data.totalAmount,
          customerEmail: email,
          customerName: `${firstName} ${lastName}`,
          status: data.status,
          items: orderItems,
          shippingAddress: { line1: address, line2: apartment, city, postcode: postalCode, country, phone },
          deliveryName: delOpt.name,
          deliveryCost: delOpt.price,
          paymentMethod: payOpt.name,
        },
      });
    }, 2000);
  };

  const handleError = (error: string) => setErrorMessage(error);

  const cardElementOptions = {
    style: {
      base: {
        fontSize: "15px",
        color: T.text,
        fontFamily: "'Instrument Sans', system-ui, sans-serif",
        "::placeholder": { color: "#8E897E" },
      },
      invalid: { color: "#c0392b" },
    },
  };


  // ── Live summaries (delivery & payment generated from selection) ──────────
  const del = DELIVERY_OPTIONS.find((d) => d.id === delivery)!;
  const pay = PAYMENT_OPTIONS.find((p) => p.id === payment)!;
  const summaries = [
    isAuthenticated ? email : (email ? `Guest checkout, ${email}` : ""),
    [[firstName, lastName].filter(Boolean).join(" "), address, postalCode].filter(Boolean).join(", "),
    `${del.name}, ${del.price === 0 ? "free" : money(del.price)}`,
    pay.name,
  ];

  // The same checks the payment button runs, applied to the step being left.
  const stepProblems = (i: number): string[] => {
    const errors: string[] = [];
    if (i === 0) {
      if (!email || email.trim() === "") errors.push("Email is required");
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push("Please enter a valid email address");
    }
    if (i === 1) {
      if (!firstName || firstName.trim() === "") errors.push("First name is required");
      if (!lastName || lastName.trim() === "") errors.push("Last name is required");
      if (!address || address.trim() === "") errors.push("Street address is required");
      if (!city || city.trim() === "") errors.push("City is required");
      if (!postalCode || postalCode.trim() === "") errors.push("Postal code is required");
      else if (postalCode.trim().length < 3) errors.push("Postal code must be at least 3 characters");
      if (!phone || phone.trim() === "") errors.push("Phone number is required");
      else if (!/^[\d\s\-\+\(\)]+$/.test(phone)) errors.push("Please enter a valid phone number");
    }
    return errors;
  };
  const goNext = (i: number) => {
    const problems = stepProblems(i);
    if (problems.length) { setStepError(problems.join("\n")); return; }
    setStepError("");
    setReached((r) => Math.max(r, i + 1));
    setActiveStep(i + 1);
  };
  const editStep = (i: number) => { setStepError(""); setActiveStep(i); };
  const stateOf = (i: number): "active" | "done" | "todo" => (activeStep === i ? "active" : i < reached ? "done" : "todo");

  // Where a summary line item links back to. Prefer the exact path captured when
  // it was added; otherwise fall back to a slug-based route by product type.
  const productHref = (item: any): string | null => {
    if (item.productUrl) return item.productUrl;
    if (item.type === "watch" && item.slug) return `/watches/${item.slug}`;
    if (item.slug) return `/product/${item.slug}`;
    return null;
  };
  // Flag the intent to return so a "Jump to checkout" tab appears on the product
  // page (rendered globally by ReturnToCheckout, cleared on arriving at checkout).
  const markReturnToCheckout = () => { try { sessionStorage.setItem("mcc_return_checkout", "1"); } catch { /* storage blocked */ } };

  const lineNote = (item: any): string =>
    item.type === "watch" ? [item.brand, item.variant_name].filter(Boolean).join(" · ") : [item.metal, item.size && `Size ${item.size}`].filter(Boolean).join(" · ");

  // Plain render helpers (called as functions, not mounted as components) so the fields and
  // the Stripe card element inside them are never remounted by a re-render.
  const step = (i: number, children: React.ReactNode) => (
    <section key={i} className="co-step" data-step={i} data-state={stateOf(i)}>
      <div className="co-stephead">
        <span className="co-num" aria-hidden="true">
          <b>{i + 1}</b>
          <svg width="12" height="10" viewBox="0 0 12 10" fill="none"><path d="M1 5.2l3.2 3.2L11 1.4" stroke={T.gold} strokeWidth="1.4" /></svg>
        </span>
        <h2>{STEP_LABELS[i]}</h2>
        <button type="button" className="co-link co-edit" data-edit={i} onClick={() => editStep(i)}>Edit</button>
      </div>
      <div className="co-sumline" data-sum={i}>{summaries[i]}</div>
      <div className="co-body">
        {children}
        {/* Step 1 shows its message inside the guest / signed-in card, next to the email field. */}
        {activeStep === i && i !== 0 && stepError && <div className="co-error" role="alert" style={{ marginTop: 18 }}>{stepError}</div>}
      </div>
    </section>
  );

  const radio = ({ id, selected, name, note, right, onClick, group }: { id: string; selected: boolean; name: string; note: string; right?: React.ReactNode; onClick: () => void; group: string }) => (
    <button key={id} type="button" role="radio" aria-checked={selected} data-radio={group} className="co-radio" onClick={onClick}>
      <span className="co-dot" />
      <span style={{ minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 15, color: T.text }}>{name}</span>
        <span style={{ display: "block", fontSize: 13.5, color: T.textMuted, marginTop: 3, lineHeight: 1.5 }}>{note}</span>
      </span>
      {right && <span style={{ fontSize: 14, color: T.text, whiteSpace: "nowrap" }}>{right}</span>}
    </button>
  );

  const totals = () => (
    <>
      <div className="co-row"><span>Subtotal</span><span>{money(subtotal)}</span></div>
      <div className="co-row"><span>{del.name}</span><span>{del.price === 0 ? "Free" : money(del.price)}</span></div>
      <div className="co-row"><span>VAT (included)</span><span>{money(vat)}</span></div>
    </>
  );

  const lines = () => (
    <div>
      {cartItems.map((item, i) => {
        const href = productHref(item);
        const img = <span className="co-thumb"><img src={getMediaUrl(item.image)} alt={item.name} /></span>;
        const details = (
          <span style={{ display: "block", minWidth: 0 }}>
            <span className="co-pname">{tidy(item.name)}</span>
            {lineNote(item) && <span className="co-pnote">{lineNote(item)}</span>}
            {item.quantity > 1 && <span className="co-pnote">Quantity {item.quantity}</span>}
          </span>
        );
        return (
          <div key={i} className="co-line">
            {href ? <Link to={href} onClick={markReturnToCheckout} title={`View ${item.name}`}>{img}</Link> : img}
            {href ? <Link to={href} onClick={markReturnToCheckout} title={`View ${item.name}`} style={{ minWidth: 0 }}>{details}</Link> : details}
            <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8 }}>
              <span style={{ fontSize: 14.5, color: T.text, whiteSpace: "nowrap" }}>{money(getPriceAsNumber(item.price) * item.quantity)}</span>
              <button type="button" className="co-link" onClick={() => removeItem(i)} title="Remove item" style={{ fontSize: 10.5 }}>Remove</button>
            </span>
          </div>
        );
      })}
    </div>
  );

  // ── Progress bar: stages 1–4 follow the open step; stage 5 lights once the order is confirmed ──
  const progressAt = successMessage ? 4 : activeStep;
  const progressState = (i: number): "current" | "done" | "todo" =>
    i === progressAt ? "current" : (successMessage ? i < 4 : i < reached) ? "done" : "todo";
  const tick = (w = 12) => (
    <svg width={w} height={Math.round(w * 0.84)} viewBox="0 0 12 10" fill="none" aria-hidden="true"><path d="M1 5.2l3.2 3.2L11 1.4" stroke="currentColor" strokeWidth="1.4" /></svg>
  );
  const progress = () => (
    <nav className="co-prog" aria-label="Checkout progress">
      <ol>
        {PROGRESS.map((label, i) => {
          const st = progressState(i);
          const inner = (
            <>
              <span className="co-prog-dot">{st === "done" ? tick(11) : i + 1}</span>
              <span className="co-prog-label">{label}{st === "done" && <span className="co-sr">, completed</span>}</span>
            </>
          );
          return (
            <li key={label} data-state={st} aria-current={st === "current" ? "step" : undefined}>
              {st === "done" && i < 4 && !successMessage
                ? <button type="button" className="co-prog-in" onClick={() => editStep(i)}>{inner}</button>
                : <span className="co-prog-in">{inner}</span>}
            </li>
          );
        })}
      </ol>
      <p className="co-prog-now" aria-hidden="true">Step {progressAt + 1} of {PROGRESS.length} · {PROGRESS[progressAt]}</p>
    </nav>
  );

  // Earrings returns rule, shown with the returns assurance whenever the bag holds earrings.
  const earringNote = () => (hasEarrings ? <p className="co-hygiene" role="note" data-hygiene>{HYGIENE_NOTE}</p> : null);

  const assurances = () => (
    <div className="co-assure-wrap">
      <ul className="co-assure">
        {ASSURANCES.map((a) => (
          <li key={a}>
            <svg width="12" height="10" viewBox="0 0 12 10" fill="none" aria-hidden="true"><path d="M1 5.2l3.2 3.2L11 1.4" stroke={T.gold} strokeWidth="1.3" /></svg>
            {/* With earrings in the bag the 30-day line must not read as covering them. */}
            {a === RETURNS_ASSURANCE && hasEarrings ? `${a} (earrings: see note below)` : a}
          </li>
        ))}
      </ul>
      {earringNote()}
    </div>
  );

  const summaryCard = () => (
    <div className="co-sumcard">
      <h2>Your order</h2>
      {lines()}
      <div style={{ marginTop: 18 }}>{totals()}</div>
      <div className="co-total"><span>Total</span><span>{money(total)}</span></div>
      {assurances()}
    </div>
  );

  const confidence = () => (
    <section className="co-conf" aria-label="Delivery and reassurance">
      <div className="co-conf-img">
        <img
          src={PACKAGING_IMAGE.src}
          alt={PACKAGING_IMAGE.alt}
          loading="lazy"
          style={{ objectPosition: PACKAGING_IMAGE.position, transform: `scale(${PACKAGING_IMAGE.zoom})`, transformOrigin: PACKAGING_IMAGE.position }}
        />
      </div>
      <div className="co-conf-in">
        <h2>Your jewellery,<span>delivered with complete confidence</span></h2>
        <ul className="co-feat">
          {CONFIDENCE.map(({ Icon, title, text }) => (
            <li key={title}>
              <Icon size={30} strokeWidth={1.1} color={T.gold} aria-hidden="true" />
              <span>
                <strong>{title}</strong>
                <span className="co-feat-text">{text}</span>
              </span>
            </li>
          ))}
        </ul>
        <div className="co-help">
          <Phone size={28} strokeWidth={1.1} color={T.gold} aria-hidden="true" />
          <div>
            <h3>Need assistance?</h3>
            <p>Our jewellery team is here to help with your purchase.</p>
            <p><a href={SHOP.telHref} className="co-u">{SHOP.tel}</a></p>
            <p><a href={`mailto:${SHOP.email}`} className="co-u">{SHOP.email}</a></p>
            <p className="co-hours">{SHOP.hours}<br />{SHOP.closed}</p>
          </div>
        </div>
      </div>
    </section>
  );

  const pageX = "clamp(20px, 4vw, 56px)";

  return (
    <div className="co" style={{ minHeight: "100vh", background: GROUND, fontFamily: FONT_BODY, color: T.text, overflowX: "clip" }}>
      <style>{`
        .co a { color: inherit; text-decoration: none; }
        .co .co-u { border-bottom: 1px solid ${T.ruleStrong}; transition: border-color 0.2s ease; }
        .co .co-u:hover { border-bottom-color: ${T.gold}; }
        @keyframes coSpin { to { transform: rotate(360deg) } }
        .co-spin { width: 14px; height: 14px; border-radius: 50%; border: 1.5px solid rgba(248,246,240,0.35); border-top-color: ${T.cream}; animation: coSpin 0.7s linear infinite; }

        /* stripped header + promise strip */
        .co-top { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; padding: 20px ${pageX}; background: ${GROUND}; border-bottom: 1px solid ${T.line}; }
        .co-word { font-family: ${FONT_LOGO}; font-size: 25px; letter-spacing: 0.16em; line-height: 1; color: ${T.text}; text-align: center; }
        .co-secure { justify-self: end; display: inline-flex; align-items: center; gap: 8px; font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: ${T.text}; }
        .co-strip { list-style: none; margin: 0; display: flex; justify-content: center; align-items: center; padding: 13px ${pageX}; background: ${T.cream}; border-bottom: 1px solid ${T.line}; }
        .co-strip li { display: flex; align-items: center; gap: 10px; padding: 2px clamp(14px, 2.6vw, 38px); font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: ${T.text}; line-height: 1.35; }
        .co-strip li + li { border-left: 1px solid ${T.ruleStrong}; }
        .co-strip svg { flex: none; }
        .co-strip .s { display: none; }

        .co-link { cursor: pointer; background: transparent; border: 0; border-bottom: 1px solid ${T.ruleStrong}; padding: 0 0 3px; font-family: ${FONT_BODY}; font-size: 11.5px; letter-spacing: 0.12em; text-transform: uppercase; color: ${T.text}; transition: border-color 0.2s ease; }
        .co-link:hover { border-bottom-color: ${T.gold}; }
        .co-btn { display: inline-flex; align-items: center; justify-content: center; gap: 12px; padding: 17px 34px; background: ${T.ink}; color: ${T.cream}; border: 0; cursor: pointer; font-family: ${FONT_BODY}; font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; transition: background 0.3s ease; }
        .co-btn:hover { background: ${T.text}; }
        .co-btn.co-wide { width: 100%; padding: 19px 24px; font-size: 12.5px; letter-spacing: 0.18em; }
        .co-place { width: 100%; margin-top: 20px; }

        /* page frame */
        .co-wrap { max-width: 1280px; margin: 0 auto; padding: clamp(30px, 4vw, 56px) ${pageX} clamp(56px, 6vw, 96px); }
        .co-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(360px, 440px); gap: clamp(36px, 5vw, 76px); align-items: start; }
        .co-left { min-width: 0; }
        .co-h1 { font-family: ${FONT_DISPLAY}; font-weight: 400; font-size: clamp(34px, 3.6vw, 48px); line-height: 1.1; margin: 0 0 clamp(22px, 2.6vw, 32px); color: ${T.text}; }

        /* five-stage progress bar */
        .co-prog { margin: 0 0 6px; padding-bottom: clamp(22px, 2.6vw, 30px); border-bottom: 1px solid ${T.line}; }
        .co-prog ol { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); }
        .co-prog li { position: relative; display: flex; justify-content: center; }
        .co-prog li::before, .co-prog li::after { content: ""; position: absolute; top: 15px; height: 1px; background: ${T.ruleStrong}; }
        .co-prog li::before { left: 0; right: 50%; }
        .co-prog li::after { left: 50%; right: 0; }
        .co-prog li:first-child::before, .co-prog li:last-child::after { display: none; }
        .co-prog li[data-state="done"]::before, .co-prog li[data-state="done"]::after, .co-prog li[data-state="current"]::before { background: ${T.gold}; }
        .co-prog-in { position: relative; z-index: 1; display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 0 4px; background: transparent; border: 0; font-family: ${FONT_BODY}; color: ${T.text}; text-align: center; cursor: default; }
        button.co-prog-in { cursor: pointer; }
        .co-prog-dot { width: 31px; height: 31px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 13px; background: ${GROUND}; border: 1px solid ${T.ruleStrong}; color: ${T.text}; }
        .co-prog li[data-state="current"] .co-prog-dot { background: ${T.ink}; border-color: ${T.ink}; color: ${T.cream}; }
        .co-prog li[data-state="done"] .co-prog-dot { border-color: ${T.gold}; color: ${T.gold}; }
        .co-prog-label { font-size: 12.5px; line-height: 1.3; color: ${T.textMuted}; }
        .co-prog li[data-state="current"] .co-prog-label { color: ${T.text}; font-weight: 500; }
        button.co-prog-in:hover .co-prog-label { color: ${T.text}; }
        .co-prog-now { display: none; }
        .co-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

        /* steps: everything is driven by data-state = active | done | todo */
        .co-step { border-top: 1px solid ${T.line}; padding: 24px 0; }
        .co-prog + .co-step { border-top: 0; }
        .co-step:last-of-type { border-bottom: 1px solid ${T.line}; }
        .co-stephead { display: grid; grid-template-columns: 32px 1fr auto; align-items: center; gap: 16px; }
        .co-stephead h2 { font-family: ${FONT_DISPLAY}; font-weight: 400; font-size: 23px; line-height: 1.2; margin: 0; color: ${T.text}; }
        .co-num { width: 32px; height: 32px; border-radius: 50%; border: 1px solid ${T.ruleStrong}; display: flex; align-items: center; justify-content: center; font-size: 13px; color: ${T.text}; }
        .co-num b { font-weight: 400; }
        .co-num svg { display: none; }
        .co-edit, .co-sumline, .co-body { display: none; }
        .co-sumline { margin: 6px 0 0 48px; font-size: 14px; color: ${T.textMuted}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .co-body { margin: 22px 0 6px 48px; }
        .co-step[data-step="0"] .co-body { margin-left: 0; }
        .co-step[data-state="active"] .co-num { background: ${T.ink}; border-color: ${T.ink}; color: ${T.cream}; }
        .co-step[data-state="active"] .co-body { display: block; }
        .co-step[data-state="done"] .co-num { border-color: ${T.gold}; }
        .co-step[data-state="done"] .co-num b { display: none; }
        .co-step[data-state="done"] .co-num svg { display: block; }
        .co-step[data-state="done"] .co-edit { display: inline-block; }
        .co-step[data-state="done"] .co-sumline { display: block; }
        .co-step[data-state="todo"] h2 { color: ${T.textMuted}; }

        /* step 1: guest checkout first, log-in second */
        .co-guest { padding: clamp(22px, 3vw, 34px); background: ${T.cream}; border: 1px solid rgba(168,129,60,0.5); }
        .co-guest-head { display: grid; grid-template-columns: 38px minmax(0, 1fr); gap: 18px; align-items: start; margin-bottom: 24px; }
        .co-guest-head svg { margin-top: 2px; }
        .co-guest-head h3 { font-family: ${FONT_DISPLAY}; font-weight: 400; font-size: clamp(23px, 2.4vw, 28px); line-height: 1.2; margin: 0 0 8px; color: ${T.text}; overflow-wrap: anywhere; }
        .co-guest-head p { margin: 0; font-size: 14.5px; line-height: 1.6; color: ${T.textMuted}; overflow-wrap: anywhere; }
        .co-req { color: #8F3222; }
        .co-guest .co-check { margin-bottom: 24px; }
        .co-or-guest { margin: 22px 0; }
        .co-login { width: 100%; display: flex; align-items: center; justify-content: center; gap: 18px; padding: 17px 20px; background: transparent; border: 1px solid ${T.text}; cursor: pointer; font-family: ${FONT_BODY}; color: ${T.text}; text-align: left; transition: background 0.2s ease; }
        .co-login:hover { background: ${T.cream}; }
        .co-login b { display: block; font-weight: 400; font-size: 12.5px; letter-spacing: 0.18em; text-transform: uppercase; }
        .co-login small { display: block; margin-top: 5px; font-size: 13.5px; color: ${T.textMuted}; }

        /* fields */
        .co-label { display: block; font-size: 13px; color: ${T.text}; margin-bottom: 7px; }
        .co-label em { font-style: normal; color: ${T.textMuted}; }
        .co-input { display: block; width: 100%; height: 52px; padding: 0 15px; background: #FFFFFF; border: 1px solid ${T.ruleStrong}; border-radius: 0; outline: none; color: ${T.text}; font-family: ${FONT_BODY}; font-size: 16px; transition: border-color 0.2s ease; }
        .co-input::placeholder { color: #8E897E; }
        .co-input:hover { border-color: #B5A990; }
        .co-input:focus { border-color: ${T.text}; }
        select.co-input { appearance: none; -webkit-appearance: none; cursor: pointer; background: #FFFFFF url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6' fill='none'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%23332F2A'/%3E%3C/svg%3E") no-repeat right 16px center; }
        .co-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
        .co-fields > .is-wide { grid-column: 1 / -1; }
        .co-check { display: flex; align-items: flex-start; gap: 11px; margin-top: 16px; font-size: 14px; line-height: 1.5; color: ${T.text}; cursor: pointer; }
        .co-check input { margin-top: 3px; width: 16px; height: 16px; accent-color: ${T.ink}; flex: none; }
        .co-card { background: #FFFFFF; border: 1px solid ${T.ruleStrong}; padding: 17px 15px; }
        .co-or { display: flex; align-items: center; gap: 14px; margin-top: 20px; font-size: 11px; letter-spacing: 0.16em; text-transform: uppercase; color: ${T.textMuted}; }
        .co-or span { flex: 1; height: 1px; background: ${T.line}; }

        .co-radios { display: grid; gap: 10px; }
        .co-radio { width: 100%; text-align: left; display: grid; grid-template-columns: 18px 1fr auto; align-items: center; gap: 15px; padding: 18px; cursor: pointer; background: transparent; border: 1px solid ${T.line}; font-family: ${FONT_BODY}; transition: border-color 0.2s ease, background 0.2s ease; }
        .co-radio:hover { border-color: ${T.ruleStrong}; }
        .co-radio[aria-checked="true"] { border-color: ${T.text}; background: ${TILE}; }
        .co-dot { width: 18px; height: 18px; border-radius: 50%; border: 1px solid ${T.ruleStrong}; display: flex; align-items: center; justify-content: center; }
        .co-radio[aria-checked="true"] .co-dot { border-color: ${T.text}; }
        .co-radio[aria-checked="true"] .co-dot::after { content: ""; width: 8px; height: 8px; border-radius: 50%; background: ${T.text}; }

        .co-note { font-size: 13.5px; line-height: 1.65; color: ${T.textMuted}; }
        .co-panel { margin-top: 18px; padding: 18px; border: 1px solid ${T.line}; font-size: 14.5px; line-height: 1.7; color: ${T.text}; }
        .co-panel a { border-bottom: 1px solid ${T.ruleStrong}; }
        .co-error { padding: 14px 16px; background: #FBEDEA; border: 1px solid #E4C4BD; font-size: 14px; line-height: 1.6; color: #8F3222; white-space: pre-line; }
        .co-ok { padding: 14px 16px; background: #EDF3EC; border: 1px solid #C3D6BD; font-size: 14px; line-height: 1.6; color: #31662A; margin-top: 16px; }

        /* right column: order summary on the page's one sand panel, then the reassurance card */
        .co-side { display: grid; gap: 24px; align-content: start; min-width: 0; }
        .co-sumcard { background: ${T.sand}; padding: clamp(22px, 2.4vw, 32px); }
        .co-sumcard h2, .co-msum h2 { font-family: ${FONT_DISPLAY}; font-weight: 400; font-size: 24px; margin: 0 0 14px; color: ${T.text}; }
        .co-line { display: grid; grid-template-columns: 72px minmax(0, 1fr) auto; gap: 16px; align-items: center; padding: 16px 0; border-bottom: 1px solid ${T.ruleStrong}; }
        .co-thumb { position: relative; display: block; width: 72px; aspect-ratio: 1 / 1.1; background: ${GROUND}; overflow: hidden; }
        .co-thumb img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; padding: 8%; mix-blend-mode: multiply; }
        .co-pname { display: block; font-size: 15px; line-height: 1.4; color: ${T.text}; }
        .co-pnote { display: block; margin-top: 3px; font-size: 13px; color: ${T.text}; opacity: 0.82; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .co-row { display: flex; justify-content: space-between; gap: 16px; font-size: 14.5px; color: ${T.text}; margin-top: 12px; }
        .co-total { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; padding-top: 18px; margin-top: 18px; border-top: 1px solid ${T.ruleStrong}; }
        .co-total span:first-child { font-size: 11.5px; letter-spacing: 0.18em; text-transform: uppercase; }
        .co-total span:last-child { font-family: ${FONT_DISPLAY}; font-size: 32px; line-height: 1; }
        .co-assure-wrap { margin-top: 24px; padding-top: 20px; border-top: 1px solid ${T.ruleStrong}; }
        .co-assure { list-style: none; margin: 0; padding: 0; display: grid; gap: 11px; }
        .co-assure li { display: flex; align-items: baseline; gap: 12px; font-size: 13.5px; line-height: 1.5; color: ${T.text}; }
        .co-assure li svg { flex: none; }
        .co-hygiene { margin: 16px 0 0; padding: 12px 14px; border-left: 2px solid ${T.gold}; background: rgba(255,255,255,0.6); font-size: 13px; line-height: 1.6; color: ${T.text}; }

        .co-conf { background: ${T.cream}; border: 1px solid ${T.line}; overflow: hidden; }
        .co-conf-img { position: relative; aspect-ratio: 16 / 10; overflow: hidden; background: ${T.sand}; }
        .co-conf-img img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
        .co-conf-in { padding: clamp(22px, 2.4vw, 30px); }
        .co-conf h2 { font-family: ${FONT_DISPLAY}; font-weight: 400; font-size: 27px; line-height: 1.2; margin: 0; color: ${T.text}; }
        .co-conf h2 span { display: block; font-size: 21px; margin-top: 2px; }
        .co-feat { list-style: none; margin: 20px 0 0; padding: 0; }
        .co-feat li { display: grid; grid-template-columns: 34px minmax(0, 1fr); gap: 18px; align-items: start; padding: 16px 0; border-top: 1px solid ${T.line}; }
        .co-feat strong { display: block; font-family: ${FONT_DISPLAY}; font-weight: 400; font-size: 17px; line-height: 1.3; color: ${T.text}; }
        .co-feat-text { display: block; margin-top: 4px; font-size: 13.5px; line-height: 1.55; color: ${T.textMuted}; }
        .co-help { display: grid; grid-template-columns: 34px minmax(0, 1fr); gap: 18px; align-items: start; padding-top: 20px; border-top: 1px solid ${T.line}; }
        .co-help h3 { font-family: ${FONT_DISPLAY}; font-weight: 400; font-size: 21px; line-height: 1.2; margin: 0 0 8px; color: ${T.text}; }
        .co-help p { margin: 0 0 6px; font-size: 14px; line-height: 1.55; color: ${T.text}; overflow-wrap: anywhere; }
        .co-help .co-hours { margin-top: 10px; color: ${T.textMuted}; }

        /* bottom trust strip: only claims that are true */
        /* extra room underneath so the floating chat button never sits on the last line */
        .co-trust { list-style: none; margin: 0; display: flex; justify-content: center; flex-wrap: wrap; row-gap: 10px; padding: 22px ${pageX} 92px; background: ${T.cream}; border-top: 1px solid ${T.line}; }
        .co-trust li { display: flex; align-items: center; gap: 10px; padding: 3px clamp(16px, 2.6vw, 38px); font-size: 13.5px; line-height: 1.5; color: ${T.text}; }
        .co-trust li + li { border-left: 1px solid ${T.ruleStrong}; }
        .co-trust svg { flex: none; }

        .co-msum, .co-mside { display: none; }
        @media (max-width: 940px) {
          .co-grid { grid-template-columns: 1fr; }
          .co-left { max-width: 680px; width: 100%; margin: 0 auto; }
          .co-side { display: none; }
          .co-msum { display: block; background: ${T.sand}; border-bottom: 1px solid ${T.line}; }
          .co-msum > button { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 16px ${pageX}; background: transparent; border: 0; cursor: pointer; font-family: ${FONT_BODY}; color: ${T.text}; }
          .co-msum-in { padding: 0 ${pageX} 22px; }
          .co-mside { display: grid; gap: 30px; margin-top: 34px; }
          .co-mside .co-assure-wrap { margin-top: 0; padding-top: 0; border-top: 0; }
          .co-mside .co-hygiene { background: ${T.cream}; }
          .co-mside .co-conf-img { aspect-ratio: 16 / 9; }
          .co-strip li { font-size: 10.5px; letter-spacing: 0.12em; }
          .co-strip .l { display: none; }
          .co-strip .s { display: inline; }
        }
        @media (max-width: 600px) {
          .co-strip { padding: 11px 6px; align-items: flex-start; }
          .co-strip li { flex: 1; flex-direction: column; gap: 6px; padding: 0 6px; text-align: center; font-size: 9.5px; letter-spacing: 0.1em; }
        }
        @media (max-width: 760px) {
          .co-trust { flex-direction: column; align-items: center; }
          .co-trust li { justify-content: center; text-align: center; }
          .co-trust li + li { border-left: 0; }
        }
        @media (max-width: 600px) {
          .co-top { grid-template-columns: auto 1fr; padding: 16px ${pageX}; }
          .co-word { text-align: right; font-size: 21px; }
          .co-secure { display: none; }
          .co-fields { grid-template-columns: 1fr; gap: 16px; }
          .co-body, .co-sumline { margin-left: 0; }
          .co-btn { width: 100%; }
          .co-radio { padding: 16px 14px; gap: 12px; }
          .co-prog-dot { width: 28px; height: 28px; font-size: 12px; }
          .co-prog li::before, .co-prog li::after { top: 14px; }
          .co-prog-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
          .co-prog-now { display: block; margin: 14px 0 0; font-size: 13px; text-align: center; color: ${T.text}; }
          .co-guest-head { grid-template-columns: 30px minmax(0, 1fr); gap: 14px; }
          .co-guest-head svg { width: 26px; height: 26px; }
          .co-login { gap: 14px; padding: 15px 16px; }
          .co-login b { letter-spacing: 0.14em; }
        }
      `}</style>

      {/* Auth Modal */}
      <CheckoutAuthModal
        isOpen={showAuthModal}
        onClose={() => setShowAuthModal(false)}
        onAuthComplete={() => setShowAuthModal(false)}
      />

      {/* Stripped header */}
      <header className="co-top">
        <span style={{ justifySelf: "start" }}><Link to="/cart" className="co-link">Back to bag</Link></span>
        <Link to="/" className="co-word" aria-label="McCulloch, home">McCulloch</Link>
        <a href={SHOP.telHref} className="co-secure" aria-label={`Call us on ${SHOP.tel}`}>
          <Phone size={13} strokeWidth={1.4} color={T.gold} aria-hidden="true" />
          {SHOP.tel}
        </a>
      </header>

      {/* Promise strip */}
      <ul className="co-strip" aria-label="Our promises">
        {STRIP.map(({ Icon, long, short }) => (
          <li key={long}>
            <Icon size={18} strokeWidth={1.2} color={T.gold} aria-hidden="true" />
            <span className="l">{long}</span>
            <span className="s">{short}</span>
          </li>
        ))}
      </ul>

      {/* Phone: order summary folds away under the header */}
      <div className="co-msum">
        <button type="button" data-msum aria-expanded={sumOpen} onClick={() => setSumOpen((v) => !v)}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 10, fontSize: 14 }}>
            {sumOpen ? "Hide order summary" : "Show order summary"}
            <svg width="10" height="6" viewBox="0 0 10 6" fill="none" aria-hidden="true" style={{ transform: sumOpen ? "rotate(180deg)" : "none", transition: "transform 0.25s ease" }}><path d="M1 1l4 4 4-4" stroke="currentColor" /></svg>
          </span>
          <span style={{ fontFamily: FONT_DISPLAY, fontSize: 24 }}>{money(total)}</span>
        </button>
        <div className="co-msum-in" data-msumbody style={{ display: sumOpen ? "block" : "none" }}>
          {lines()}
          {totals()}
          {earringNote()}
        </div>
      </div>

      <div className="co-wrap">
        <div className="co-grid">
          {/* Left: progress and the four steps */}
          <div className="co-left">
            <h1 className="co-h1">Checkout</h1>
            {progress()}

            {/* 1. Contact details: guest checkout is the default, log-in is the alternative */}
            {step(0, <>
              {!isAuthenticated ? (
                <>
                  <div className="co-guest" data-guest>
                    <div className="co-guest-head">
                      <User size={32} strokeWidth={1.1} color={T.gold} aria-hidden="true" />
                      <div>
                        <h3>Checkout as a guest</h3>
                        <p>No account required. Simply enter your email address to continue with your purchase.</p>
                      </div>
                    </div>
                    <label className="co-label" htmlFor="co-email">Email address <span className="co-req" aria-hidden="true">*</span></label>
                    <input id="co-email" className="co-input" type="email" autoComplete="email" inputMode="email" aria-required="true" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
                    <label className="co-check">
                      <input type="checkbox" checked={keepUpdated} onChange={(e) => setKeepUpdated(e.target.checked)} />
                      Keep me up to date on new collections and private viewings
                    </label>
                    <button type="button" className="co-btn co-wide" data-next={0} onClick={() => goNext(0)}>
                      Continue as guest <ArrowRight size={17} strokeWidth={1.3} aria-hidden="true" />
                    </button>
                    {activeStep === 0 && stepError && <div className="co-error" role="alert" style={{ marginTop: 16 }}>{stepError}</div>}
                  </div>
                  <div className="co-or co-or-guest"><span />or<span /></div>
                  <button type="button" className="co-login" data-login onClick={() => setShowAuthModal(true)}>
                    <User size={24} strokeWidth={1.2} aria-hidden="true" />
                    <span>
                      <b>Log in to your account</b>
                      <small>For returning customers</small>
                    </span>
                  </button>
                </>
              ) : (
                <div className="co-guest" data-signedin>
                  <div className="co-guest-head">
                    <User size={32} strokeWidth={1.1} color={T.gold} aria-hidden="true" />
                    <div>
                      <h3>Welcome back{user?.firstName ? `, ${user.firstName}` : ""}</h3>
                      <p>Signed in as {user?.email}. We have filled in the details we hold for you.</p>
                    </div>
                  </div>
                  <label className="co-label" htmlFor="co-email">Email for order updates</label>
                  <input id="co-email" className="co-input" type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
                  <label className="co-check">
                    <input type="checkbox" checked={keepUpdated} onChange={(e) => setKeepUpdated(e.target.checked)} />
                    Keep me up to date on new collections and private viewings
                  </label>
                  <button type="button" className="co-btn co-wide" data-next={0} onClick={() => goNext(0)}>
                    Continue <ArrowRight size={17} strokeWidth={1.3} aria-hidden="true" />
                  </button>
                  {activeStep === 0 && stepError && <div className="co-error" role="alert" style={{ marginTop: 16 }}>{stepError}</div>}
                </div>
              )}
            </>)}

            {/* 2. Delivery address */}
            {step(1, <>
              <div className="co-fields">
                <div className="is-wide">
                  <label className="co-label" htmlFor="co-country">Country / region</label>
                  <select id="co-country" className="co-input" autoComplete="country-name" value={country} onChange={(e) => setCountry(e.target.value)}>
                    <option value="United Kingdom">United Kingdom</option>
                    <option value="United States">United States</option>
                    <option value="Canada">Canada</option>
                  </select>
                </div>
                <div><label className="co-label" htmlFor="co-first">First name</label><input id="co-first" className="co-input" autoComplete="given-name" value={firstName} onChange={(e) => setFirstName(e.target.value)} /></div>
                <div><label className="co-label" htmlFor="co-last">Last name</label><input id="co-last" className="co-input" autoComplete="family-name" value={lastName} onChange={(e) => setLastName(e.target.value)} /></div>
                <div className="is-wide"><label className="co-label" htmlFor="co-addr">Address</label><input id="co-addr" className="co-input" autoComplete="address-line1" value={address} onChange={(e) => setAddress(e.target.value)} /></div>
                <div className="is-wide"><label className="co-label" htmlFor="co-apt">Apartment, suite, etc. <em>(optional)</em></label><input id="co-apt" className="co-input" autoComplete="address-line2" value={apartment} onChange={(e) => setApartment(e.target.value)} /></div>
                <div><label className="co-label" htmlFor="co-city">Town / city</label><input id="co-city" className="co-input" autoComplete="address-level2" value={city} onChange={(e) => setCity(e.target.value)} /></div>
                <div><label className="co-label" htmlFor="co-post">Postcode</label><input id="co-post" className="co-input" autoComplete="postal-code" value={postalCode} onChange={(e) => setPostalCode(e.target.value)} /></div>
                <div className="is-wide"><label className="co-label" htmlFor="co-tel">Telephone</label><input id="co-tel" className="co-input" type="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
              </div>
              <div style={{ marginTop: 24 }}><button type="button" className="co-btn" data-next={1} onClick={() => goNext(1)}>Continue</button></div>
            </>)}

            {/* 3. Delivery method */}
            {step(2, <>
              <div className="co-radios" role="radiogroup" aria-label="Delivery method">
                {DELIVERY_OPTIONS.map((o) => (
                  radio({ id: o.id, group: "delivery", selected: delivery === o.id, name: o.name, note: o.note, right: o.price === 0 ? "Free" : money(o.price), onClick: () => setDelivery(o.id) })
                ))}
              </div>
              <div style={{ marginTop: 24 }}><button type="button" className="co-btn" data-next={2} onClick={() => goNext(2)}>Continue</button></div>
            </>)}

            {/* 4. Payment. Kept mounted (hidden when inactive) so the Stripe CardElement keeps
                the entered card details if the customer steps back to fix an earlier field. */}
            {step(3, <>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "10px 20px", marginBottom: 16 }}>
                <span className="co-note">All transactions are secure and encrypted.</span>
                <PaymentBadges align="flex-start" />
              </div>
              <div className="co-radios" role="radiogroup" aria-label="Payment method">
                {PAYMENT_OPTIONS.map((o) => (
                  radio({ id: o.id, group: "payment", selected: payment === o.id, name: o.name, note: o.note, onClick: () => setPayment(o.id) })
                ))}
              </div>

              {/* Card fields render only when card selected */}
              {payment === "card" && (
                <div style={{ marginTop: 22 }} data-paycard>
                  {stripePromise ? (
                    <Elements stripe={stripePromise}>
                      <PaymentForm
                        email={email} firstName={firstName} lastName={lastName} address={address} apartment={apartment}
                        city={city} postalCode={postalCode} country={country} phone={phone} total={total} cartItems={cartItems}
                        onSuccess={handleSuccess} onError={handleError} isProcessing={isProcessing} setIsProcessing={setIsProcessing}
                        cardElementOptions={cardElementOptions}
                      />
                    </Elements>
                  ) : (
                    <div className="co-panel" style={{ marginTop: 0 }}>Payment system is being configured. Please contact us to complete your order.</div>
                  )}
                </div>
              )}
              {payment === "transfer" && (
                <div className="co-panel" data-paytransfer>
                  To pay by bank transfer, call us on <a href="tel:01159257552">0115 925 7552</a> or email <a href="mailto:has@mccullochjewellers.co.uk">has@mccullochjewellers.co.uk</a> and we will send the account details.
                </div>
              )}

              <p className="co-note" style={{ margin: "18px 0 0" }}>
                By placing your order you agree to our <Link to="/terms" style={{ borderBottom: `1px solid ${T.ruleStrong}` }}>terms of sale</Link> and <Link to="/privacy" style={{ borderBottom: `1px solid ${T.ruleStrong}` }}>privacy policy</Link>. VAT is included in the price shown.
              </p>

              {/* Error / success */}
              {errorMessage && <div className="co-error" role="alert" style={{ marginTop: 16 }}>{errorMessage}</div>}
              {successMessage && (
                <div className="co-ok" role="status">
                  <span style={{ display: "block" }}>{successMessage}</span>
                  {orderData && (
                    <span style={{ display: "block", fontSize: 13, marginTop: 6 }}>
                      Order ID: {orderData.orderId}<br />Total: £{orderData.totalAmount}<br />Status: {orderData.status}
                    </span>
                  )}
                </div>
              )}
            </>)}

            {/* Phone and tablet: there is no side column, so the assurances and reassurance card follow the steps */}
            <div className="co-mside">
              {assurances()}
              {confidence()}
            </div>
          </div>

          {/* Right: order summary, then the reassurance card */}
          <aside className="co-side">
            {summaryCard()}
            {confidence()}
          </aside>
        </div>
      </div>

      {/* Bottom trust strip */}
      <ul className="co-trust" aria-label="Buying from McCulloch">
        <li>
          <ShieldCheck size={18} strokeWidth={1.2} color={T.gold} aria-hidden="true" />
          <Link to="/warranty" target="_blank" rel="noopener" className="co-u">1-year warranty against manufacturing faults</Link>
        </li>
        <li>
          <MapPin size={18} strokeWidth={1.2} color={T.gold} aria-hidden="true" />
          <span>Our showroom: {SHOP.address}</span>
        </li>
        <li>
          <Link to="/delivery" target="_blank" rel="noopener" className="co-u">Delivery information</Link>
          <span aria-hidden="true" style={{ color: T.ruleStrong }}>·</span>
          <Link to="/returns" target="_blank" rel="noopener" className="co-u">Returns policy</Link>
          <ArrowRight size={15} strokeWidth={1.3} aria-hidden="true" />
        </li>
      </ul>
    </div>
  );
};

export default CheckoutV2;
