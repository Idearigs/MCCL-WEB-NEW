const stripe = process.env.STRIPE_SECRET_KEY
  ? require('stripe')(process.env.STRIPE_SECRET_KEY)
  : null;
const asyncHandler = require('../middleware/asyncHandler');
const { getModels } = require('../models');
const { logger, postgresDB } = require('../config/database');
const { Sequelize } = require('sequelize');
const { sendOrderConfirmationEmail, sendOwnerOrderNotificationEmail, sendOrderStatusUpdateEmail } = require('../services/emailService');
const { generateOrderNumber } = require('../utils/orderUtils');
const { getWatchModels } = require('../models/watchModels');
const { estimateDiamondPriceGBP } = require('../services/diamondPricingService');

// Metal colour (as stored on a cart item) → the price_overrides keys it can map to.
// Used only as a fallback when the exact priceKey isn't on the cart item.
const METAL_COLOUR_KEYS = {
  platinum: ['platinum'],
  silver: ['silver'],
  rose: ['gold_9kt_rose', 'gold_14kt_rose', 'gold_18kt_rose'],
  yellow: ['gold_9kt_yellow', 'gold_14kt_yellow', 'gold_18kt_yellow'],
  white: ['gold_9kt', 'gold_14kt', 'gold_18kt'],
};
// Deliberately far below any real diamond price — only there to catch gross
// underpayment of the centre stone, never to price it exactly.
const MIN_DIAMOND_GBP_PER_CARAT = 150;

// order product_id / variant_id columns are UUID; a non-UUID cart id (some watch /
// live-stock refs) makes Postgres throw "invalid input syntax for uuid". Guard every
// lookup and insert with this so a stray id can never break checkout.
const isUuid = (s) => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

// Bound a promise so a slow/degraded upstream (Nivoda) can't stall checkout.
const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
]);

/**
 * Recompute an authoritative minimum price for the cart from the database.
 * - Variants: the variant's own price (exact).
 * - Configured rings: the stored per-metal mount override for the exact chosen
 *   metal (via priceKey), or the cheapest mount for the chosen colour as a floor,
 *   plus a conservative diamond floor for Nivoda rings.
 * - Everything else: sale_price || base_price.
 * The caller rejects any charge that falls below this (minus a small tolerance).
 */
async function computeServerFloor(cartItems, models) {
  const { Product, ProductVariant, ProductPricingConfig } = models;
  let floor = 0;
  for (const item of (cartItems || [])) {
    const qty = Math.max(1, parseInt(item.quantity, 10) || 1);
    let unit = null;

    // Never let one cart line abort the whole verification. A non-UUID id (some
    // watch / live-stock refs) would otherwise make findByPk throw a Postgres
    // "invalid input syntax for uuid" and 400 the entire checkout.
    try {
    if (item.variant_id && isUuid(item.variant_id) && ProductVariant) {
      const v = await ProductVariant.findByPk(item.variant_id, { attributes: ['price'] });
      if (v && v.price != null) unit = parseFloat(v.price);
    }

    if ((unit == null || isNaN(unit)) && item.product_id && isUuid(item.product_id) && Product) {
      const product = await Product.findByPk(item.product_id, {
        attributes: ['base_price', 'sale_price', 'nivoda_enabled'],
        include: ProductPricingConfig ? [{ model: ProductPricingConfig, as: 'pricingConfig', attributes: ['price_overrides'] }] : [],
      });
      if (product) {
        const overrides = product.pricingConfig && product.pricingConfig.price_overrides;
        const opts = item.selectedOptions || {};
        if (overrides && typeof overrides === 'object') {
          let mount = null;
          // Exact mount for the chosen metal, when the cart carries the pricing key
          if (opts.priceKey && overrides[opts.priceKey] != null) {
            mount = parseFloat(overrides[opts.priceKey]);
          }
          // Fallback: cheapest mount for the chosen metal colour
          if (mount == null || isNaN(mount)) {
            const colour = String(item.metal || opts.metal || '').toLowerCase();
            let keys = null;
            for (const c of Object.keys(METAL_COLOUR_KEYS)) { if (colour.includes(c)) { keys = METAL_COLOUR_KEYS[c]; break; } }
            const vals = (keys || Object.keys(overrides)).map(k => parseFloat(overrides[k])).filter(v => !isNaN(v) && v > 0);
            mount = vals.length ? Math.min(...vals) : (parseFloat(product.sale_price || product.base_price) || 0);
          }
          let lineFloor = mount;
          const carat = opts.carat != null ? parseFloat(opts.carat) : NaN;
          if (product.nivoda_enabled && !isNaN(carat) && carat > 0) {
            // Authoritatively re-price the centre stone from its specs so a tampered
            // checkout amount can't underpay it (the old flat 150/ct stub let a £2,900/ct
            // stone through for £150/ct). Use the conservative live MIN price; fall back
            // to the gross-underpayment stub only if the Nivoda lookup is unavailable.
            let diamondFloor = carat * MIN_DIAMOND_GBP_PER_CARAT;
            try {
              // Cap at 8s: if Nivoda is slow/down, fall back to the stub floor rather
              // than stalling checkout (the cascade could otherwise stack 15s timeouts).
              const est = await withTimeout(estimateDiamondPriceGBP({
                carat: opts.carat,
                clarity: opts.clarity,
                color: opts.colour || opts.color,
                cut: opts.cut,
                stoneType: opts.stoneType,
              }), 8000, 'diamond floor lookup');
              if (est && est.min > 0) diamondFloor = est.min;
            } catch (diamondErr) {
              logger.warn(`Diamond floor lookup failed for product ${item.product_id}, using stub: ${diamondErr.message}`);
            }
            lineFloor += diamondFloor;
          }
          unit = lineFloor;
        } else {
          unit = parseFloat(product.sale_price || product.base_price);
        }
      }
    }
    } catch (itemErr) {
      logger.warn(`Floor lookup failed for item ${item.product_id}: ${itemErr.message}`);
      unit = null;
    }

    // Fallback when we couldn't authoritatively price this line (unknown / non-UUID
    // id, lookup error, or unpriced product): use the client-sent line price so a
    // legitimate checkout is never blocked. Configured rings (valid UUID) still get
    // the strict server floor above, so this can't be used to underpay them.
    if (unit == null || isNaN(unit) || unit <= 0) {
      const clientPrice = parseFloat(item.price);
      if (!isNaN(clientPrice) && clientPrice > 0) unit = clientPrice;
    }

    if (unit != null && !isNaN(unit) && unit > 0) floor += unit * qty;
  }
  return floor;
}

// ── Binding the order to the priced cart ────────────────────────────────────
// create-intent prices the cart and stores each line's identity (product, variant,
// quantity, unit price) in the PaymentIntent's metadata. confirm builds the order only
// if the cart it is given is exactly that cart, so a cheap paid intent cannot be
// confirmed with different, more expensive items. Stripe allows 50 metadata keys of up
// to 500 characters, which bounds the number of cart lines.
const MAX_CART_LINES = 40;
const cartLine = (i) => [
  String((i && i.product_id) || ''),
  String((i && i.variant_id) || ''),
  Math.max(1, parseInt(i && i.quantity, 10) || 1),
  (Number.parseFloat(i && i.price) || 0).toFixed(2),
].join('|').slice(0, 490);

/**
 * Create a payment intent for the cart
 * POST /api/v1/payments/create-intent
 */
// ── Delivery address helpers ────────────────────────────────────────────────
// A paid order is useless without somewhere to send it, so no payment may start
// without a full delivery address and contact details.
const COUNTRY_CODES = { 'united kingdom': 'GB', 'united states': 'US', canada: 'CA' };
const clip = (v, n = 200) => (v == null ? '' : String(v).trim().slice(0, n));
const cleanAddress = (a = {}) => ({
  street: clip(a.street), apartment: clip(a.apartment) || undefined, city: clip(a.city, 100),
  postalCode: clip(a.postalCode, 20), country: clip(a.country, 60) || 'United Kingdom', phone: clip(a.phone, 40),
});
const addressProblems = (a, customer = {}) => {
  const missing = [];
  if (!clip(customer.name)) missing.push('your name');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clip(customer.email))) missing.push('a valid email address');
  if (!a.street) missing.push('street address');
  if (!a.city) missing.push('town or city');
  if (a.postalCode.length < 3) missing.push('postcode');
  if (!a.phone) missing.push('phone number');
  return missing;
};
// The copy of the address Stripe holds on the PaymentIntent (set at create-intent).
const addressFromIntent = (pi) => {
  const s = pi && pi.shipping;
  if (!s || !s.address || !s.address.line1) return null;
  const country = Object.keys(COUNTRY_CODES).find((k) => COUNTRY_CODES[k] === s.address.country);
  return {
    street: s.address.line1 || '', apartment: s.address.line2 || undefined, city: s.address.city || '',
    postalCode: s.address.postal_code || '', country: country ? country.replace(/\b\w/g, (c) => c.toUpperCase()) : (s.address.country || 'United Kingdom'),
    phone: s.phone || '',
  };
};

const createPaymentIntent = asyncHandler(async (req, res) => {
  if (!stripe) {
    return res.status(503).json({
      success: false,
      message: 'Payment service is not configured'
    });
  }

  const { amount, currency = 'gbp', description, cartItems, customerId } = req.body;

  if (!amount || amount <= 0) {
    return res.status(400).json({
      success: false,
      message: 'Invalid amount'
    });
  }

  // Prices are in pounds; the floor below is a GBP figure, so the charge must be too.
  if (String(currency).toLowerCase() !== 'gbp') {
    return res.status(400).json({ success: false, message: 'Payments are taken in pounds sterling only.' });
  }
  // An empty cart has no price floor, so it must not be chargeable.
  if (!Array.isArray(cartItems) || cartItems.length === 0) {
    return res.status(400).json({ success: false, message: 'Your bag is empty.' });
  }
  if (cartItems.length > MAX_CART_LINES) {
    return res.status(400).json({ success: false, message: `Please check out at most ${MAX_CART_LINES} different items at a time.` });
  }

  // No delivery address, no payment (WTC-20261205-49446 was paid with none).
  const shipTo = cleanAddress(req.body.shippingAddress || {});
  const customer = req.body.customer || {};
  const missingDetails = addressProblems(shipTo, customer);
  if (missingDetails.length) {
    logger.warn(`Payment refused before charging: missing ${missingDetails.join(', ')}`);
    return res.status(400).json({
      success: false,
      message: `Please add ${missingDetails.join(', ')} before paying.`
    });
  }

  // ── SECURITY: never trust the client-sent amount blindly ──────────────────
  // Recompute an authoritative price floor from the database and reject any
  // amount that falls below it. This closes the "pay £1 for a £10,000 ring"
  // tampering vector. For configured rings the mount is priced exactly from the
  // stored per-metal overrides (via the cart's priceKey); the centre diamond on
  // Nivoda rings adds a conservative per-carat floor on top.
  try {
    const models = getModels();
    const serverFloor = await computeServerFloor(cartItems, models);
    const TOLERANCE = 0.05; // 5% headroom for rounding / minor live-price drift
    if (serverFloor > 0 && amount < serverFloor * (1 - TOLERANCE)) {
      logger.warn(`Payment amount rejected: client £${amount} is below server floor £${serverFloor.toFixed(2)} (cart ${JSON.stringify((cartItems || []).map(i => i.product_id))})`);
      return res.status(400).json({
        success: false,
        message: 'Order total could not be verified. Please refresh your bag and try again.'
      });
    }
  } catch (validationError) {
    // A validation lookup failure must not silently allow an unvalidated charge.
    logger.error('Payment amount validation error:', validationError.message);
    return res.status(400).json({
      success: false,
      message: 'Unable to verify order total. Please try again.'
    });
  }

  try {
    // Create payment intent with Stripe
    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(amount * 100), // Convert to pence
      currency: 'gbp',
      description: description || 'McCulloch Purchase',
      // Stripe keeps its own copy of where the order goes: it shows on the payment in
      // the dashboard and is the fallback if the confirm call arrives without it.
      shipping: {
        name: clip(customer.name, 100),
        phone: shipTo.phone || undefined,
        address: {
          line1: shipTo.street,
          line2: shipTo.apartment || undefined,
          city: shipTo.city,
          postal_code: shipTo.postalCode,
          country: COUNTRY_CODES[shipTo.country.toLowerCase()] || undefined,
        },
      },
      metadata: {
        customerId: String(customerId || 'guest').slice(0, 100),
        cart_n: String(cartItems.length),
        ...Object.fromEntries(cartItems.map((it, k) => [`c${k}`, cartLine(it)])),
      }
    });

    res.json({
      success: true,
      data: {
        clientSecret: paymentIntent.client_secret,
        paymentIntentId: paymentIntent.id,
        amount: paymentIntent.amount / 100,
        currency: paymentIntent.currency
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to create payment intent',
      error: error.message
    });
  }
});

/**
 * Confirm payment and create order
 * POST /api/v1/payments/confirm
 */
const confirmPayment = asyncHandler(async (req, res) => {
  if (!stripe) {
    return res.status(503).json({
      success: false,
      message: 'Payment service is not configured'
    });
  }

  const { paymentIntentId, customerEmail, customerName, customerPhone, shippingAddress, cartItems } = req.body;

  if (!paymentIntentId || !cartItems || cartItems.length === 0) {
    return res.status(400).json({
      success: false,
      message: 'Missing required fields'
    });
  }

  try {
    const { Order, OrderItem, Product, ProductVariant, ProductImage } = getModels();

    // Get the payment intent from Stripe
    const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);

    if (paymentIntent.status !== 'succeeded') {
      return res.status(400).json({
        success: false,
        message: 'Payment not confirmed',
        status: paymentIntent.status
      });
    }

    // SECURITY: the order must be the cart that create-intent priced and was paid for.
    if (paymentIntent.currency !== 'gbp') {
      logger.error(`Confirm rejected: intent ${paymentIntentId} is in ${paymentIntent.currency}, not GBP`);
      return res.status(400).json({ success: false, message: 'This payment could not be matched to your bag. Please contact us and quote ' + paymentIntentId + '.' });
    }
    const md = paymentIntent.metadata || {};
    const lineCount = parseInt(md.cart_n, 10);
    if (lineCount > 0) {
      const expected = Array.from({ length: lineCount }, (_, k) => md[`c${k}`] || '').sort();
      const given = cartItems.map(cartLine).sort();
      if (expected.length !== given.length || expected.some((v, k) => v !== given[k])) {
        logger.error(`Confirm rejected: cart does not match the cart priced for intent ${paymentIntentId}`);
        return res.status(400).json({ success: false, message: 'Your payment was received but could not be matched to your bag. Please contact us and quote ' + paymentIntentId + '.' });
      }
    } else {
      // Intent created before cart binding existed: re-price the given cart instead.
      const floor = await computeServerFloor(cartItems, getModels());
      if (!(floor > 0) || paymentIntent.amount / 100 < floor * 0.95) {
        logger.error(`Confirm rejected: paid £${paymentIntent.amount / 100} below floor £${floor} for intent ${paymentIntentId}`);
        return res.status(400).json({ success: false, message: 'Your payment was received but could not be matched to your bag. Please contact us and quote ' + paymentIntentId + '.' });
      }
    }

    // SECURITY / idempotency: one PaymentIntent = one order. If an order already
    // exists for this intent, return it instead of creating a duplicate. This also
    // stops a succeeded intent id from being replayed to mint extra orders.
    const existingOrder = await Order.findOne({ where: { stripe_payment_id: paymentIntentId } });
    if (existingOrder) {
      logger.info(`Idempotent confirm: order ${existingOrder.order_number} already exists for intent ${paymentIntentId}`);
      return res.json({
        success: true,
        data: {
          orderId: existingOrder.id,
          orderNumber: existingOrder.order_number,
          totalAmount: existingOrder.total_amount,
          status: existingOrder.status,
          paymentStatus: existingOrder.payment_status,
          alreadyProcessed: true
        }
      });
    }

    if (!OrderItem) {
      throw new Error('OrderItem model is undefined');
    }

    // Generate professional order number based on product type
    // Format: JWL-YYYYMMDD-XXXXX (jewelry), WTC-YYYYMMDD-XXXXX (watches), MXD-YYYYMMDD-XXXXX (mixed)
    const orderNumber = generateOrderNumber(cartItems);

    // Delivery address: what checkout sent, else the copy on the PaymentIntent. The money
    // is already taken here, so a missing address must not block the order: flag it loudly.
    let deliverTo = cleanAddress(shippingAddress || {});
    if (!deliverTo.street || !deliverTo.city || !deliverTo.postalCode) {
      const fromStripe = addressFromIntent(paymentIntent);
      if (fromStripe) deliverTo = cleanAddress(fromStripe);
    }
    const addressMissing = !deliverTo.street || !deliverTo.city || !deliverTo.postalCode;
    if (addressMissing) logger.error(`Order ${orderNumber} paid with NO delivery address (intent ${paymentIntentId})`);

    // Create the order, all its items, and the inventory decrements inside ONE
    // transaction. If anything fails mid-way the whole thing rolls back, so we
    // never persist a half-order or leave stock decremented for an order that
    // didn't fully save.
    const sequelize = postgresDB();
    let order;
    const createdItems = [];
    const t = await sequelize.transaction();
    try {
      order = await Order.create({
        order_number: orderNumber,
        customer_name: customerName || 'Guest',
        customer_email: customerEmail,
        status: 'pending',
        payment_status: 'paid',
        payment_method: 'stripe',
        stripe_payment_id: paymentIntentId,
        total_amount: paymentIntent.amount / 100,
        currency: paymentIntent.currency.toUpperCase(),
        shipping_address: JSON.stringify(deliverTo),
        notes: addressMissing
          ? 'Order created from Stripe payment. DELIVERY ADDRESS MISSING: contact the customer before dispatch.'
          : 'Order created from Stripe payment'
      }, { transaction: t });

      for (const item of cartItems) {
        // Build attributes object with all product customizations
        const attributes = {};
        if (item.selectedOptions) {
          Object.assign(attributes, item.selectedOptions);
        }
        // Also store individual fields for backwards compatibility
        if (item.metal) attributes.metal = item.metal;
        if (item.size) attributes.size = item.size;
        if (item.brand) attributes.brand = item.brand;
        if (item.variant_name) attributes.variant_name = item.variant_name;

        const orderItem = await OrderItem.create({
          order_id: order.id,
          // UUID columns — only store a real UUID, else null (name/type/attrs still snapshot the item)
          product_id: isUuid(item.product_id) ? item.product_id : null,
          product_variant_id: isUuid(item.variant_id) ? item.variant_id : null,
          product_name: item.name || 'Product',
          product_type: item.type || null,
          quantity: item.quantity,
          unit_price: item.price,
          total_price: item.price * item.quantity,
          attributes: Object.keys(attributes).length > 0 ? attributes : null
        }, { transaction: t });

        // Resolve a product image for the confirmation emails: prefer the cart-supplied
        // image, else fall back to the product's primary image.
        let itemImage = item.image || item.image_url || null;
        if (!itemImage && ProductImage && isUuid(item.product_id)) {
          try {
            const primaryImg = await ProductImage.findOne({
              where: { product_id: item.product_id },
              order: [['is_primary', 'DESC'], ['sort_order', 'ASC']],
              transaction: t,
            });
            if (primaryImg) itemImage = primaryImg.image_url;
          } catch (imgErr) {
            logger.warn(`Could not load image for product ${item.product_id}: ${imgErr.message}`);
          }
        }

        const emailItem = typeof orderItem.toJSON === 'function' ? orderItem.toJSON() : { ...orderItem };
        emailItem.image = itemImage;
        emailItem.sku = item.sku || null;
        createdItems.push(emailItem);
        logger.info(`Order item created: ${orderItem.id}`);

        // Update inventory if applicable. Floor at 0 so concurrent orders for the
        // last unit can never drive stock negative (matters for one-off live-stock pieces).
        const qty = Math.max(0, parseInt(item.quantity, 10) || 0);
        if (isUuid(item.variant_id)) {
          const variant = await ProductVariant.findByPk(item.variant_id, { transaction: t });
          if (variant) {
            await variant.update({ stock_quantity: Math.max(0, (variant.stock_quantity || 0) - qty) }, { transaction: t });
          }
        } else if (isUuid(item.product_id)) {
          const product = await Product.findByPk(item.product_id, { transaction: t });
          if (product) {
            await product.update({ stock_quantity: Math.max(0, (product.stock_quantity || 0) - qty) }, { transaction: t });
          }
        }
      }

      await t.commit();
    } catch (txErr) {
      await t.rollback();
      throw txErr;
    }

    // The order is committed — respond to the customer immediately. The two
    // confirmation emails are sent in the background (fire-and-forget) so a slow
    // or unavailable SMTP server can never delay or fail the checkout response.
    res.json({
      success: true,
      data: {
        orderId: order.id,
        orderNumber: order.order_number,
        totalAmount: order.total_amount,
        status: order.status,
        paymentStatus: order.payment_status
      }
    });

    // ── Background emails (not awaited) ──────────────────────────────────────
    // First add each item's product code (SKU) for the owner. Looked up only after the
    // order is committed and the customer has their answer, and every lookup is guarded,
    // so a missing code can never fail or delay a paid order.
    (async () => {
    await Promise.all(createdItems.map(async (emailItem, k) => {
      const src = cartItems[k] || {};
      try {
        if (src.type === 'watch') {
          const { Watch } = getWatchModels() || {};
          const w = Watch && isUuid(src.product_id) ? await Watch.findByPk(src.product_id, { attributes: ['sku', 'model_number'] }) : null;
          if (w) emailItem.sku = w.sku || w.model_number || null;
        } else {
          const v = ProductVariant && isUuid(src.variant_id) ? await ProductVariant.findByPk(src.variant_id, { attributes: ['sku'] }) : null;
          const p = !(v && v.sku) && Product && isUuid(src.product_id) ? await Product.findByPk(src.product_id, { attributes: ['sku'] }) : null;
          emailItem.sku = (v && v.sku) || (p && p.sku) || emailItem.sku || null;
        }
      } catch (skuErr) {
        logger.warn(`Order ${order.order_number}: could not look up the product code for item ${k + 1}: ${skuErr.message}`);
      }
    }));

    sendOrderConfirmationEmail({
      id: order.id,
      customerEmail,
      customerName,
      orderNumber: order.order_number,
      totalAmount: order.total_amount,
      currency: order.currency,
      items: createdItems,
      shippingAddress: order.shipping_address,
      createdAt: order.createdAt
    })
      .then(() => logger.info(`Order confirmation email sent: ${order.order_number}`))
      .catch(emailError => logger.error(`Failed to send confirmation email: ${emailError.message}`));

    sendOwnerOrderNotificationEmail({
      id: order.id,
      customerEmail,
      customerName,
      customerPhone: customerPhone || deliverTo.phone,
      orderNumber: order.order_number,
      totalAmount: order.total_amount,
      currency: order.currency,
      items: createdItems,
      shippingAddress: order.shipping_address,
      createdAt: order.createdAt,
      paymentIntentId,
    })
      .then(() => logger.info(`Owner order notification sent: ${order.order_number}`))
      .catch(emailError => logger.error(`Failed to send owner notification: ${emailError.message}`));
    })().catch(bgErr => logger.error(`Order ${order.order_number}: background emails failed: ${bgErr.message}`));
  } catch (error) {
    logger.error('Error in confirmPayment:', { message: error.message });
    res.status(500).json({
      success: false,
      message: 'Failed to confirm payment'
    });
  }
});

/**
 * Get order details
 * GET /api/v1/payments/order/:orderId
 */
const getOrder = asyncHandler(async (req, res) => {
  const { orderId } = req.params;

  try {
    const { Order, OrderItem } = getModels();

    // Get order with items + first product image via subquery (no association needed)
    const order = await Order.findByPk(orderId, {
      include: [
        {
          model: OrderItem,
          as: 'items',
          attributes: [
            'id', 'product_id', 'product_name', 'product_type',
            'quantity', 'unit_price', 'total_price', 'attributes',
            [
              Sequelize.literal(`(
                CASE
                  WHEN "items".product_type = 'watch' THEN (
                    SELECT image_url FROM watch_images
                    WHERE watch_id = "items".product_id
                    ORDER BY is_primary DESC, sort_order ASC
                    LIMIT 1
                  )
                  ELSE (
                    SELECT image_url FROM product_images
                    WHERE product_id = "items".product_id
                    ORDER BY is_primary DESC, sort_order ASC
                    LIMIT 1
                  )
                END
              )`),
              'image_url'
            ]
          ]
        }
      ]
    });

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }

    res.json({
      success: true,
      data: order
    });
  } catch (error) {
    logger.error('Error in getOrder:', { message: error.message });
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve order'
    });
  }
});

/**
 * Handle Stripe webhook events
 * POST /api/v1/webhooks/stripe
 */
const handleWebhook = asyncHandler(async (req, res) => {
  const sig = req.headers['stripe-signature'];

  let event;

  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    logger.error('Webhook signature verification failed');
    return res.status(400).send('Webhook Error: invalid signature');
  }

  try {
    // Handle different event types
    switch (event.type) {
      case 'payment_intent.succeeded':
        await handlePaymentIntentSucceeded(event.data.object);
        break;

      case 'payment_intent.payment_failed':
        await handlePaymentIntentFailed(event.data.object);
        break;

      case 'payment_intent.canceled':
        await handlePaymentIntentCanceled(event.data.object);
        break;

      case 'payment_intent.processing':
        await handlePaymentIntentProcessing(event.data.object);
        break;

      case 'payment_intent.requires_action':
        await handlePaymentIntentRequiresAction(event.data.object);
        break;

      default:
        logger.info(`Unhandled webhook event type: ${event.type}`);
    }

    res.json({ received: true });
  } catch (error) {
    logger.error('Webhook handler error:', { message: error.message });
    res.status(500).json({ error: 'Webhook processing failed' });
  }
});

/**
 * Payment intent succeeded - update order
 */
async function handlePaymentIntentSucceeded(paymentIntent) {
  logger.info(`Payment succeeded: ${paymentIntent.id}`);

  try {
    const { Order } = getModels();
    const order = await Order.findOne({ where: { stripe_payment_id: paymentIntent.id } });
    if (order) {
      await order.update({ payment_status: 'paid' });
      logger.info(`Order payment confirmed: ${order.id}`);
    }
  } catch (error) {
    logger.error('Error in handlePaymentIntentSucceeded:', { message: error.message });
  }
}

/**
 * Payment intent failed
 */
async function handlePaymentIntentFailed(paymentIntent) {
  logger.warn(`Payment failed: ${paymentIntent.id}`);

  try {
    const { Order } = getModels();
    const order = await Order.findOne({ where: { stripe_payment_id: paymentIntent.id } });
    if (order) await order.update({ payment_status: 'failed' });
  } catch (error) {
    logger.error('Error in handlePaymentIntentFailed:', { message: error.message });
  }
}

/**
 * Payment intent canceled
 */
async function handlePaymentIntentCanceled(paymentIntent) {
  logger.info(`Payment canceled: ${paymentIntent.id}`);

  try {
    const { Order } = getModels();
    const order = await Order.findOne({ where: { stripe_payment_id: paymentIntent.id } });
    if (order) await order.update({ payment_status: 'canceled' });
  } catch (error) {
    logger.error('Error in handlePaymentIntentCanceled:', { message: error.message });
  }
}

/**
 * Payment intent processing
 */
async function handlePaymentIntentProcessing(paymentIntent) {
  logger.info(`Payment processing: ${paymentIntent.id}`);

  try {
    const { Order } = getModels();
    const order = await Order.findOne({ where: { stripe_payment_id: paymentIntent.id } });
    if (order) await order.update({ payment_status: 'processing' });
  } catch (error) {
    logger.error('Error in handlePaymentIntentProcessing:', { message: error.message });
  }
}

/**
 * Payment intent requires action (3D Secure)
 */
async function handlePaymentIntentRequiresAction(paymentIntent) {
  logger.info(`Payment requires action (3DS): ${paymentIntent.id}`);

  try {
    const { Order } = getModels();
    const order = await Order.findOne({ where: { stripe_payment_id: paymentIntent.id } });
    if (order) await order.update({ payment_status: 'requires_action' });
  } catch (error) {
    logger.error('Error in handlePaymentIntentRequiresAction:', { message: error.message });
  }
}

/**
 * Get all orders with optional filtering (admin)
 * GET /api/v1/payments/orders
 */
const getAllOrders = asyncHandler(async (req, res) => {
  try {
    const { Order, OrderItem } = getModels();

    // Paginate so the admin order list stays fast as orders accumulate.
    // Backwards compatible: without params it returns the newest 200 orders.
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 200));
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);

    const { rows: orders, count: total } = await Order.findAndCountAll({
      include: [
        {
          model: OrderItem,
          as: 'items',
          attributes: ['id', 'product_id', 'product_name', 'product_type', 'quantity', 'unit_price', 'total_price'],
          required: false // Use LEFT JOIN instead of INNER JOIN
        }
      ],
      order: [['createdAt', 'DESC']],
      attributes: [
        'id',
        'order_number',
        'customer_name',
        'customer_email',
        'status',
        'payment_status',
        'payment_method',
        'total_amount',
        'currency',
        'shipping_address',
        'notes',
        'createdAt',
        'updatedAt'
      ],
      limit,
      offset,
      distinct: true,   // correct total count when joining items
      subQuery: false,  // Prevent subquery issues with includes
      raw: false
    });

    res.json({
      success: true,
      data: {
        orders: orders || [],
        pagination: { total, limit, offset, returned: (orders || []).length }
      }
    });
  } catch (error) {
    logger.error('Error in getAllOrders:', { message: error.message });
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve orders'
    });
  }
});

/**
 * Update order status (admin)
 * PATCH /api/v1/payments/order/:orderId/status
 */
const updateOrderStatus = asyncHandler(async (req, res) => {
  const { orderId } = req.params;
  const { status } = req.body;

  if (!status) {
    return res.status(400).json({
      success: false,
      message: 'Status is required'
    });
  }

  const validStatuses = ['pending', 'processing', 'shipped', 'delivered', 'cancelled'];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid status. Must be one of: ' + validStatuses.join(', ')
    });
  }

  try {
    const { Order } = getModels();

    const order = await Order.findByPk(orderId);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }

    const oldStatus = order.status;
    await order.update({ status });

    // Send status update email
    try {
      await sendOrderStatusUpdateEmail({
        id: order.id,
        customerEmail: order.customer_email,
        customerName: order.customer_name,
        orderNumber: order.order_number,
        trackingNumber: order.tracking_number
      }, status);
      logger.info(`Order status update email sent: ${order.order_number}`);
    } catch (emailError) {
      logger.error(`Failed to send status update email: ${emailError.message}`);
    }

    res.json({
      success: true,
      data: {
        orderId: order.id,
        orderNumber: order.order_number,
        status: order.status,
        message: 'Order status updated successfully'
      }
    });
  } catch (error) {
    logger.error('Error in updateOrderStatus:', { message: error.message });
    res.status(500).json({
      success: false,
      message: 'Failed to update order status'
    });
  }
});

/**
 * Update order details (status, tracking, notes)
 * PATCH /api/v1/payments/order/:orderId
 */
const updateOrderDetails = asyncHandler(async (req, res) => {
  const { orderId } = req.params;
  const { status, tracking_number, notes } = req.body;

  try {
    const { Order } = getModels();

    const order = await Order.findByPk(orderId);
    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }

    const updates = {};
    if (status !== undefined) {
      const validStatuses = ['pending', 'processing', 'shipped', 'delivered', 'cancelled'];
      if (!validStatuses.includes(status)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid status. Must be one of: ' + validStatuses.join(', ')
        });
      }
      updates.status = status;
      if (status === 'shipped' && !order.shipped_at) {
        updates.shipped_at = new Date();
      }
      if (status === 'delivered' && !order.delivered_at) {
        updates.delivered_at = new Date();
      }
    }
    if (tracking_number !== undefined) updates.tracking_number = tracking_number;
    if (notes !== undefined) updates.notes = notes;

    await order.update(updates);

    // Send status update email if status changed
    if (status && status !== order.status) {
      try {
        await sendOrderStatusUpdateEmail({
          id: order.id,
          customerEmail: order.customer_email,
          customerName: order.customer_name,
          orderNumber: order.order_number,
          trackingNumber: updates.tracking_number || order.tracking_number
        }, status);
      } catch (emailError) {
        logger.error(`Failed to send status update email: ${emailError.message}`);
      }
    }

    res.json({
      success: true,
      data: order
    });
  } catch (error) {
    logger.error('Error in updateOrderDetails:', { message: error.message });
    res.status(500).json({
      success: false,
      message: 'Failed to update order'
    });
  }
});

module.exports = {
  createPaymentIntent,
  confirmPayment,
  getOrder,
  handleWebhook,
  getAllOrders,
  updateOrderStatus,
  updateOrderDetails
};
