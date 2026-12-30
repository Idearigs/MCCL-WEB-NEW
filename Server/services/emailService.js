const nodemailer = require('nodemailer');
const { logger } = require('../config/database');

const FROM_ADDRESS = process.env.EMAIL_FROM || 'noreply@buymediamonds.co.uk';
const FROM_NAME    = process.env.EMAIL_FROM_NAME || 'Andrew McCulloch Jewellers';
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || 'has@mccullochjewellers.co.uk';
const FRONTEND_URL  = process.env.FRONTEND_URL  || 'https://mccullochjewellers.co.uk';
// Owner/admin address that receives a notification for every new order.
// Comma-separate OWNER_ORDER_EMAIL in the env to notify more than one person.
const OWNER_ORDER_EMAIL = process.env.OWNER_ORDER_EMAIL || 'has@mccullochjewellers.co.uk';
// Media host for product images inside emails (must be absolute URLs for mail clients).
const MEDIA_BASE = (process.env.MEDIA_BASE || 'https://api.buymediamonds.co.uk').replace(/\/$/, '');
const absMedia = (u) => {
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  return MEDIA_BASE + (u.startsWith('/') ? u : '/' + u);
};

function createTransporter() {
  return nodemailer.createTransport({
    host:   process.env.SMTP_HOST || 'smtpout.secureserver.net',
    port:   parseInt(process.env.SMTP_PORT || '465'),
    secure: process.env.SMTP_SECURE !== 'false', // true for port 465
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
    tls: {
      rejectUnauthorized: false,
    },
  });
}

const emailHeader = `
  <div style="text-align:center; padding: 32px 0 24px; border-bottom: 2px solid #C9A96E;">
    <div style="font-size:26px; font-weight:300; letter-spacing:4px; color:#1a1a1a; text-transform:uppercase;">McCulloch</div>
    <div style="font-size:11px; letter-spacing:2px; color:#9a8a70; margin-top:4px; text-transform:uppercase;">Fine Jewellery</div>
  </div>`;

const emailFooter = `
  <div style="text-align:center; margin-top:40px; padding-top:24px; border-top:1px solid #e5e7eb; color:#9ca3af; font-size:12px; line-height:1.8;">
    <p style="margin:0 0 4px;">&copy; ${new Date().getFullYear()} Andrew McCulloch Jewellers. All rights reserved.</p>
    <p style="margin:0 0 4px;"><a href="${FRONTEND_URL}" style="color:#C9A96E; text-decoration:none;">${FRONTEND_URL.replace(/^https?:\/\//, '').replace(/\/$/, '')}</a></p>
    <p style="margin:0;">Questions? Email us at <a href="mailto:${SUPPORT_EMAIL}" style="color:#C9A96E; text-decoration:none;">${SUPPORT_EMAIL}</a></p>
  </div>`;

/**
 * Send order confirmation email to customer
 */
// Order data comes from the checkout request, so every string is HTML-escaped (values
// and attribute keys, recursively) before it is placed in an email. customerEmail is
// kept raw because it is also the SMTP recipient / reply-to; it is escaped where shown.
function escHtmlDeep(v) {
  if (typeof v === 'string') return esc(v);
  if (v == null || typeof v !== 'object' || v instanceof Date) return v;
  if (Array.isArray(v)) return v.map(escHtmlDeep);
  const out = {};
  for (const [k, val] of Object.entries(v)) out[esc(k)] = escHtmlDeep(val);
  return out;
}
// The order's address is stored as JSON text. It must be parsed BEFORE escaping: escaping
// the text first turned its quotes into &quot;, JSON.parse failed, and every order email
// showed only "United Kingdom" under the delivery address.
const parseAddress = (a) => {
  if (typeof a === 'string') { try { return JSON.parse(a) || {}; } catch { return {}; } }
  return a && typeof a === 'object' ? a : {};
};
const escOrderForHtml = (o) => {
  const src = { ...(o || {}) };
  if ('shippingAddress' in src) src.shippingAddress = parseAddress(src.shippingAddress);
  return { ...escHtmlDeep(src), customerEmail: o && o.customerEmail };
};
// Street, flat, town, county, postcode, country: in delivery-label order.
const addressLinesOf = (a = {}) => [
  a.street || a.line1 || '',
  a.apartment || a.street2 || a.line2 || '',
  a.city || '',
  a.county || a.state || '',
  a.postalCode || a.postal_code || '',
  a.country || 'United Kingdom',
].filter(Boolean);
const addressIsMissing = (a = {}) => !(a.street || a.line1) || !a.city || !(a.postalCode || a.postal_code);
const gbp = (v) => '£' + (parseFloat(v) || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const sendOrderConfirmationEmail = async (orderData) => {
  const {
    id: orderId,
    customerEmail,
    customerName,
    orderNumber,
    totalAmount,
    currency = 'GBP',
    items = [],
    shippingAddress,
    createdAt,
  } = escOrderForHtml(orderData);
  const orderStatusUrl = orderId ? `${FRONTEND_URL}/orders/${orderId}` : `${FRONTEND_URL}/orders`;

  const orderDate = new Date(createdAt).toLocaleDateString('en-GB', {
    year: 'numeric', month: 'long', day: 'numeric',
  });

  const addressLines = addressLinesOf(shippingAddress).join('<br>');

  const itemsHTML = items.map(item => {
    const attrs = item.attributes ? Object.entries(item.attributes)
      .filter(([k, v]) => !['variant_name', 'nivodaDiamond', 'priceKey'].includes(k) && typeof v !== 'object')
      .map(([k, v]) => `${k.charAt(0).toUpperCase() + k.slice(1)}: ${v}`)
      .join(' · ') : '';
    const img = absMedia(item.image);
    const thumb = img
      ? `<img src="${img}" alt="${item.product_name}" width="60" height="60" style="width:60px; height:60px; object-fit:cover; border-radius:6px; border:1px solid #f0e8da; display:block;" />`
      : `<div style="width:60px; height:60px; border-radius:6px; border:1px solid #f0e8da; background:#faf6ee;"></div>`;
    return `
      <tr>
        <td style="padding:14px 12px 14px 0; border-bottom:1px solid #f0e8da; vertical-align:top; width:60px;">${thumb}</td>
        <td style="padding:14px 0; border-bottom:1px solid #f0e8da; vertical-align:top;">
          <div style="font-weight:500; color:#1a1a1a;">${item.product_name}</div>
          ${attrs ? `<div style="font-size:12px; color:#9a8a70; margin-top:3px;">${attrs}</div>` : ''}
        </td>
        <td style="padding:14px 8px; border-bottom:1px solid #f0e8da; text-align:center; color:#4b5563; vertical-align:top;">×${item.quantity}</td>
        <td style="padding:14px 0; border-bottom:1px solid #f0e8da; text-align:right; font-weight:500; color:#1a1a1a; vertical-align:top;">
          £${parseFloat(item.total_price).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </td>
      </tr>`;
  }).join('');

  const totalFormatted = parseFloat(totalAmount).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Order Confirmation – ${orderNumber}</title></head>
<body style="margin:0; padding:0; background:#f9f6f1; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f9f6f1; padding:32px 16px;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px; background:#ffffff; border-radius:8px; overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,0.06);">
        <tr><td style="padding:0 40px 40px;">

          ${emailHeader}

          <div style="margin-top:32px; color:#374151; font-size:15px; line-height:1.7;">

            <p style="margin:0 0 8px;">Dear <strong>${customerName}</strong>,</p>
            <p style="margin:0 0 24px; color:#6b7280;">Thank you for your order. We've received your payment and are preparing your jewellery with care.</p>

            <div style="background:#fdf8f2; border:1px solid #e8d5b7; border-radius:6px; padding:20px; margin-bottom:28px;">
              <div style="font-size:12px; letter-spacing:2px; color:#9a8a70; text-transform:uppercase; margin-bottom:6px;">Order Reference</div>
              <div style="font-size:22px; font-weight:300; letter-spacing:2px; color:#C9A96E;">${orderNumber}</div>
              <div style="font-size:13px; color:#9ca3af; margin-top:4px;">${orderDate}</div>
            </div>

            <div style="margin-bottom:28px;">
              <div style="font-size:13px; font-weight:600; letter-spacing:1px; text-transform:uppercase; color:#1a1a1a; margin-bottom:16px;">Your Items</div>
              <table width="100%" cellpadding="0" cellspacing="0">
                <thead>
                  <tr>
                    <th colspan="2" style="text-align:left; font-size:12px; color:#9ca3af; font-weight:400; padding-bottom:10px; border-bottom:2px solid #C9A96E;">Product</th>
                    <th style="text-align:center; font-size:12px; color:#9ca3af; font-weight:400; padding-bottom:10px; border-bottom:2px solid #C9A96E; width:50px;">Qty</th>
                    <th style="text-align:right; font-size:12px; color:#9ca3af; font-weight:400; padding-bottom:10px; border-bottom:2px solid #C9A96E; width:100px;">Amount</th>
                  </tr>
                </thead>
                <tbody>${itemsHTML}</tbody>
              </table>
              <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;">
                <tr>
                  <td style="text-align:right; padding:14px 0 0; font-size:18px; font-weight:500; color:#C9A96E; border-top:2px solid #C9A96E;">
                    Total: £${totalFormatted}
                  </td>
                </tr>
              </table>
            </div>

            <div style="margin-bottom:28px;">
              <div style="font-size:13px; font-weight:600; letter-spacing:1px; text-transform:uppercase; color:#1a1a1a; margin-bottom:12px;">Shipping To</div>
              <div style="color:#4b5563; line-height:1.8;">${addressLines}</div>
            </div>

            <div style="background:#f0faf4; border-left:3px solid #10b981; padding:16px 20px; border-radius:4px; margin-bottom:28px;">
              <div style="font-weight:500; color:#166534; margin-bottom:4px;">Payment Confirmed</div>
              <div style="font-size:13px; color:#6b7280;">Your payment of <strong>£${totalFormatted}</strong> has been successfully received.</div>
            </div>

            <div style="margin-bottom:28px;">
              <div style="font-size:13px; font-weight:600; letter-spacing:1px; text-transform:uppercase; color:#1a1a1a; margin-bottom:12px;">What Happens Next?</div>
              <ol style="padding-left:20px; color:#4b5563; font-size:14px; line-height:2; margin:0;">
                <li>Our team will prepare and inspect your jewellery</li>
                <li>Your order will be securely packaged</li>
                <li>You'll receive a shipping confirmation with tracking details</li>
              </ol>
            </div>

            <div style="background:#fdf8f2; border-left:3px solid #C9A96E; padding:16px 20px; border-radius:4px; margin-bottom:28px;">
              <div style="font-weight:500; color:#1a1a1a; margin-bottom:4px;">Bespoke &amp; made-to-order pieces</div>
              <div style="font-size:13px; color:#6b7280; line-height:1.7;">For bespoke items, please allow a maximum of <strong>6 weeks</strong> for your piece to be handcrafted with care before it is dispatched.</div>
            </div>

            <div style="text-align:center; margin-top:32px;">
              <a href="${orderStatusUrl}" style="display:inline-block; background:#C9A96E; color:#ffffff; padding:14px 36px; text-decoration:none; border-radius:4px; font-size:14px; letter-spacing:1px; text-transform:uppercase;">View Order Status</a>
              <div style="margin-top:14px;"><a href="${FRONTEND_URL}" style="color:#9a8a70; font-size:13px; text-decoration:none;">Continue shopping</a></div>
            </div>

          </div>

          ${emailFooter}

        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  const transporter = createTransporter();
  const result = await transporter.sendMail({
    from:    `"${FROM_NAME}" <${FROM_ADDRESS}>`,
    to:      customerEmail,
    subject: `Order Confirmed – ${orderNumber} | Andrew McCulloch Jewellers`,
    html,
    replyTo: SUPPORT_EMAIL,
  });

  logger.info(`Order confirmation email sent to ${customerEmail} (${orderNumber})`);
  return result;
};

/**
 * Plain-text copy of the owner's order email: every detail, one per line, ready to
 * copy into the shop's till / POS. Built from the raw (unescaped) order data.
 */
const ownerOrderText = (o = {}, orderDate = '') => {
  const a = parseAddress(o.shippingAddress);
  const missing = addressIsMissing(a);
  const L = [];
  L.push(`NEW ORDER ${o.orderNumber || ''}`, orderDate, '');
  if (missing) L.push('*** DELIVERY ADDRESS MISSING: contact the customer before dispatch ***', '');
  L.push('CUSTOMER', o.customerName || '', o.customerEmail || '', o.customerPhone || a.phone || '', '');
  L.push('DELIVER TO');
  if (missing) L.push('(no address given)');
  else L.push(o.customerName || '', ...addressLinesOf(a), a.phone ? `Phone: ${a.phone}` : '');
  L.push('', 'ITEMS');
  for (const it of o.items || []) {
    const at = it.attributes || {};
    L.push(`${it.quantity} x ${it.product_name}`);
    if (it.sku) L.push(`    Product code (SKU): ${it.sku}`);
    for (const [k, v] of Object.entries(at)) {
      if (v == null || typeof v === 'object' || ['priceKey', 'nivodaDiamond'].includes(k)) continue;
      L.push(`    ${k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' ')}: ${v}`);
    }
    const nd = at.nivodaDiamond;
    if (nd && typeof nd === 'object') {
      L.push(`    Centre diamond: ${[nd.carat && `${nd.carat}ct`, nd.shape, nd.color && `colour ${nd.color}`, nd.clarity && `clarity ${nd.clarity}`, nd.cut && `cut ${nd.cut}`].filter(Boolean).join(', ')}`);
      if (nd.certNumber) L.push(`    Certificate: ${[nd.lab, nd.certNumber].filter(Boolean).join(' ')}`);
      if (nd.nivodaId) L.push(`    Nivoda ref: ${nd.nivodaId}`);
    }
    L.push(`    ${gbp(it.total_price)}${parseInt(it.quantity, 10) > 1 ? ` (${gbp(it.unit_price)} each)` : ''}`);
  }
  L.push('', `TOTAL PAID: ${gbp(o.totalAmount)} ${o.currency || 'GBP'} by card (Stripe)`);
  if (o.paymentIntentId) L.push(`Stripe ref: ${o.paymentIntentId}`);
  L.push('', `Admin: ${FRONTEND_URL}/admin/orders`);
  return L.join('\n');
};

/**
 * Notify the shop owner of a new order (sent to OWNER_ORDER_EMAIL).
 * Same order data shape as sendOrderConfirmationEmail.
 */
const sendOwnerOrderNotificationEmail = async (orderData) => {
  const {
    customerEmail,
    customerName,
    customerPhone,
    orderNumber,
    totalAmount,
    currency = 'GBP',
    items = [],
    shippingAddress,
    createdAt,
    paymentIntentId,
  } = escOrderForHtml(orderData);

  const orderDate = new Date(createdAt).toLocaleString('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });

  const address = shippingAddress || {};
  const noAddress = addressIsMissing(address);
  const addressLines = [customerName, ...addressLinesOf(address), address.phone ? `Phone: ${address.phone}` : '']
    .filter(Boolean).join('<br>');

  const itemsHTML = items.map(item => {
    const a = item.attributes || {};
    // Keep the generic attribute line clean — diamond specs get their own highlighted
    // "source from Nivoda" block below, so drop them (and internal keys) from here.
    const DIAMOND_KEYS = ['variant_name', 'nivodaDiamond', 'priceKey', 'stoneType', 'carat', 'clarity', 'colour', 'color', 'cut'];
    const attrs = Object.entries(a)
      .filter(([k, v]) => !DIAMOND_KEYS.includes(k) && typeof v !== 'object')
      .map(([k, v]) => `${k.charAt(0).toUpperCase() + k.slice(1)}: ${v}`)
      .join(' · ');

    // Centre-diamond "to source" block (engagement rings with a Nivoda stone).
    const nd = a.nivodaDiamond || null;
    const shape = (nd && nd.shape) || a.shape || '';
    const carat = (nd && nd.carat) || a.carat || '';
    const color = (nd && nd.color) || a.colour || a.color || '';
    const clarity = (nd && nd.clarity) || a.clarity || '';
    const cut = (nd && nd.cut) || a.cut || '';
    const stoneType = a.stoneType || (nd ? '' : '');
    const hasDiamond = !!(nd || a.carat || a.clarity);
    const cert = nd && nd.certNumber ? `${nd.lab || ''} ${nd.certNumber}`.trim() : '';
    const nivodaRef = nd && nd.nivodaId ? nd.nivodaId : '';
    const searchUrl = 'https://platform.nivoda.com/diamonds' + (nd && nd.certNumber ? `?search=${encodeURIComponent(nd.certNumber)}` : '');
    const diamondBlock = hasDiamond ? `
          <div style="margin-top:10px; padding:12px 14px; background:#fbf6ea; border:1px solid #e8d5b7; border-radius:6px;">
            <div style="font-size:10.5px; letter-spacing:1px; text-transform:uppercase; color:#9a8a70; margin-bottom:6px;">Centre diamond — source from Nivoda</div>
            <div style="font-size:13px; color:#1a1a1a; line-height:1.6;">${[stoneType, carat ? `${carat}ct` : '', shape, color ? `Colour ${color}` : '', clarity ? `Clarity ${clarity}` : '', cut ? `Cut ${cut}` : ''].filter(Boolean).join(' · ')}</div>
            ${cert ? `<div style="font-size:12px; color:#6b5d44; margin-top:4px;">Certificate: ${cert}</div>` : ''}
            ${nivodaRef ? `<div style="font-size:12px; color:#6b5d44; margin-top:2px;">Nivoda ref: ${nivodaRef}</div>` : ''}
            <a href="${searchUrl}" style="display:inline-block; margin-top:8px; font-size:12px; color:#C9A96E; text-decoration:none;">Find on Nivoda &rarr;</a>
          </div>` : '';

    const img = absMedia(item.image);
    const thumb = img
      ? `<img src="${img}" alt="${item.product_name}" width="60" height="60" style="width:60px; height:60px; object-fit:cover; border-radius:6px; border:1px solid #f0e8da; display:block;" />`
      : `<div style="width:60px; height:60px; border-radius:6px; border:1px solid #f0e8da; background:#faf6ee;"></div>`;
    return `
      <tr>
        <td style="padding:14px 12px 14px 0; border-bottom:1px solid #f0e8da; vertical-align:top; width:60px;">${thumb}</td>
        <td style="padding:14px 0; border-bottom:1px solid #f0e8da; vertical-align:top;">
          <div style="font-weight:500; color:#1a1a1a;">${item.product_name}</div>
          ${item.sku ? `<div style="font-size:13px; color:#1a1a1a; margin-top:4px;">Product code (SKU): <strong>${item.sku}</strong></div>` : ''}
          ${parseInt(item.quantity, 10) > 1 ? `<div style="font-size:12px; color:#9a8a70; margin-top:3px;">${gbp(item.unit_price)} each</div>` : ''}
          ${attrs ? `<div style="font-size:12px; color:#9a8a70; margin-top:3px;">${attrs}</div>` : ''}
          ${diamondBlock}
        </td>
        <td style="padding:14px 8px; border-bottom:1px solid #f0e8da; text-align:center; color:#4b5563; vertical-align:top;">×${item.quantity}</td>
        <td style="padding:14px 0; border-bottom:1px solid #f0e8da; text-align:right; font-weight:500; color:#1a1a1a; vertical-align:top;">
          £${parseFloat(item.total_price).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </td>
      </tr>`;
  }).join('');

  const totalFormatted = parseFloat(totalAmount).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>New Order – ${orderNumber}</title></head>
<body style="margin:0; padding:0; background:#f9f6f1; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f9f6f1; padding:32px 16px;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px; background:#ffffff; border-radius:8px; overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,0.06);">
        <tr><td style="padding:0 40px 40px;">

          ${emailHeader}

          <div style="margin-top:32px; color:#374151; font-size:15px; line-height:1.7;">

            <div style="background:#fdf8f2; border:1px solid #e8d5b7; border-radius:6px; padding:20px; margin-bottom:28px;">
              <div style="font-size:12px; letter-spacing:2px; color:#9a8a70; text-transform:uppercase; margin-bottom:6px;">New Order Received</div>
              <div style="font-size:22px; font-weight:300; letter-spacing:2px; color:#C9A96E;">${orderNumber}</div>
              <div style="font-size:13px; color:#9ca3af; margin-top:4px;">${orderDate}</div>
            </div>

            ${noAddress ? `<div style="background:#fdecea; border:1px solid #f5c2bd; border-radius:6px; padding:16px 20px; margin-bottom:28px; color:#a1251b; font-size:14px; line-height:1.6;">
              <strong>DELIVERY ADDRESS MISSING.</strong> Contact the customer for their address before dispatch.
            </div>` : ''}

            <div style="margin-bottom:28px;">
              <div style="font-size:13px; font-weight:600; letter-spacing:1px; text-transform:uppercase; color:#1a1a1a; margin-bottom:12px;">Customer</div>
              <div style="color:#4b5563; line-height:1.8;">
                <strong>${customerName || '—'}</strong><br>
                <a href="mailto:${esc(customerEmail)}" style="color:#C9A96E; text-decoration:none;">${esc(customerEmail)}</a>
                ${customerPhone ? `<br>${customerPhone}` : ''}
              </div>
            </div>

            <div style="margin-bottom:28px;">
              <div style="font-size:13px; font-weight:600; letter-spacing:1px; text-transform:uppercase; color:#1a1a1a; margin-bottom:16px;">Items Ordered</div>
              <table width="100%" cellpadding="0" cellspacing="0">
                <thead>
                  <tr>
                    <th colspan="2" style="text-align:left; font-size:12px; color:#9ca3af; font-weight:400; padding-bottom:10px; border-bottom:2px solid #C9A96E;">Product</th>
                    <th style="text-align:center; font-size:12px; color:#9ca3af; font-weight:400; padding-bottom:10px; border-bottom:2px solid #C9A96E; width:50px;">Qty</th>
                    <th style="text-align:right; font-size:12px; color:#9ca3af; font-weight:400; padding-bottom:10px; border-bottom:2px solid #C9A96E; width:100px;">Amount</th>
                  </tr>
                </thead>
                <tbody>${itemsHTML}</tbody>
              </table>
              <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;">
                <tr>
                  <td style="text-align:right; padding:14px 0 0; font-size:18px; font-weight:500; color:#C9A96E; border-top:2px solid #C9A96E;">
                    Total: £${totalFormatted} ${currency}
                  </td>
                </tr>
              </table>
            </div>

            <div style="margin-bottom:28px;">
              <div style="font-size:13px; font-weight:600; letter-spacing:1px; text-transform:uppercase; color:#1a1a1a; margin-bottom:12px;">Deliver To</div>
              <div style="color:#4b5563; line-height:1.8;">${noAddress ? '<strong style="color:#a1251b;">No address given: contact the customer.</strong>' : addressLines}</div>
            </div>

            <div style="margin-bottom:28px;">
              <div style="font-size:13px; font-weight:600; letter-spacing:1px; text-transform:uppercase; color:#1a1a1a; margin-bottom:12px;">Payment</div>
              <div style="color:#4b5563; line-height:1.8;">
                Paid in full: <strong>£${totalFormatted} ${currency}</strong> by card (Stripe)<br>
                ${paymentIntentId ? `Stripe ref: ${paymentIntentId}` : ''}
              </div>
            </div>

            <div style="text-align:center; margin-top:32px;">
              <a href="${FRONTEND_URL}/admin/orders" style="display:inline-block; background:#C9A96E; color:#ffffff; padding:14px 36px; text-decoration:none; border-radius:4px; font-size:14px; letter-spacing:1px; text-transform:uppercase;">View in Admin</a>
            </div>

          </div>

          ${emailFooter}

        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  const text = ownerOrderText(orderData, orderDate);
  const recipients = OWNER_ORDER_EMAIL.split(',').map(s => s.trim()).filter(Boolean);
  const transporter = createTransporter();
  const result = await transporter.sendMail({
    from:    `"${FROM_NAME}" <${FROM_ADDRESS}>`,
    to:      recipients,
    subject: `New Order – ${orderNumber} – £${totalFormatted}${noAddress ? ' – ADDRESS MISSING' : ''}`,
    html,
    text,
    replyTo: customerEmail, // owner can reply straight to the customer
  });

  logger.info(`Owner order notification sent to ${recipients.join(', ')} (${orderNumber})`);
  return result;
};

/**
 * Send order status update email to customer
 */
const sendOrderStatusUpdateEmail = async (orderData, newStatus) => {
  const {
    customerEmail,
    customerName,
    orderNumber,
    trackingNumber = null,
  } = escOrderForHtml(orderData);

  const statusConfig = {
    processing: {
      subject: `Your Order is Being Prepared – ${orderNumber}`,
      title:   'We\'re Preparing Your Order',
      colour:  '#f59e0b',
      bg:      '#fef3c7',
      message: 'Our team is carefully preparing and inspecting your jewellery. We\'ll be in touch as soon as it ships.',
    },
    shipped: {
      subject: `Your Order Has Shipped – ${orderNumber}`,
      title:   'Your Order is On Its Way',
      colour:  '#3b82f6',
      bg:      '#dbeafe',
      message: trackingNumber
        ? `Your jewellery has been dispatched. Track your parcel using tracking number: <strong>${trackingNumber}</strong>.`
        : 'Your jewellery has been dispatched. You\'ll receive tracking details shortly.',
    },
    delivered: {
      subject: `Order Delivered – ${orderNumber}`,
      title:   'Your Order Has Been Delivered',
      colour:  '#10b981',
      bg:      '#dcfce7',
      message: 'Your order has been delivered. We hope you love your new jewellery! If you have any questions, please don\'t hesitate to contact us.',
    },
    cancelled: {
      subject: `Order Cancelled – ${orderNumber}`,
      title:   'Your Order Has Been Cancelled',
      colour:  '#ef4444',
      bg:      '#fee2e2',
      message: 'Your order has been cancelled. If you believe this is a mistake or have any questions, please contact our team and we\'ll be happy to help.',
    },
  };

  const cfg = statusConfig[newStatus] || {
    subject: `Order Update – ${orderNumber}`,
    title:   'Order Status Updated',
    colour:  '#6b7280',
    bg:      '#f3f4f6',
    message: `Your order status has been updated to: ${newStatus}.`,
  };

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${cfg.subject}</title></head>
<body style="margin:0; padding:0; background:#f9f6f1; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f9f6f1; padding:32px 16px;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px; background:#ffffff; border-radius:8px; overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,0.06);">
        <tr><td style="padding:0 40px 40px;">

          ${emailHeader}

          <div style="margin-top:32px; color:#374151; font-size:15px; line-height:1.7;">

            <p style="margin:0 0 8px;">Dear <strong>${customerName}</strong>,</p>

            <div style="background:${cfg.bg}; border-left:4px solid ${cfg.colour}; border-radius:4px; padding:20px 24px; margin:24px 0;">
              <div style="font-size:17px; font-weight:600; color:#1a1a1a; margin-bottom:8px;">${cfg.title}</div>
              <p style="margin:0; color:#4b5563; font-size:14px; line-height:1.7;">${cfg.message}</p>
            </div>

            <div style="background:#fdf8f2; border:1px solid #e8d5b7; border-radius:6px; padding:16px 20px; margin-bottom:28px;">
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="font-size:12px; color:#9a8a70; text-transform:uppercase; letter-spacing:1px;">Order</td>
                  <td style="text-align:right; font-size:15px; font-weight:500; color:#C9A96E;">${orderNumber}</td>
                </tr>
                ${trackingNumber ? `<tr>
                  <td style="font-size:12px; color:#9a8a70; text-transform:uppercase; letter-spacing:1px; padding-top:8px;">Tracking</td>
                  <td style="text-align:right; font-size:14px; font-weight:500; color:#1a1a1a; padding-top:8px;">${trackingNumber}</td>
                </tr>` : ''}
              </table>
            </div>

            <p style="color:#6b7280; font-size:13px;">If you have any questions, please contact us at <a href="mailto:${SUPPORT_EMAIL}" style="color:#C9A96E;">${SUPPORT_EMAIL}</a>.</p>

          </div>

          ${emailFooter}

        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  const transporter = createTransporter();
  const result = await transporter.sendMail({
    from:    `"${FROM_NAME}" <${FROM_ADDRESS}>`,
    to:      customerEmail,
    subject: cfg.subject,
    html,
    replyTo: SUPPORT_EMAIL,
  });

  logger.info(`Order status email (${newStatus}) sent to ${customerEmail} (${orderNumber})`);
  return result;
};

/**
 * Luxury welcome email — sent once, when a customer first creates an account
 * (email sign-up or first Google sign-in).
 */
const sendWelcomeEmail = async (customerEmail, firstName) => {
  const name = (firstName && String(firstName).trim()) || 'there';

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Welcome to Andrew McCulloch Jewellers</title></head>
<body style="margin:0; padding:0; background:#f9f6f1; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f9f6f1; padding:32px 16px;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px; background:#ffffff; border-radius:8px; overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,0.06);">
        <tr><td style="padding:0 40px 40px;">

          ${emailHeader}

          <div style="margin-top:34px; color:#374151; font-size:15px; line-height:1.75;">

            <div style="font-size:11px; letter-spacing:3px; color:#C9A96E; text-transform:uppercase; margin-bottom:14px;">Welcome</div>
            <h1 style="font-family:Cambria,'Times New Roman',serif; font-weight:400; font-size:30px; line-height:1.15; color:#1a1a1a; margin:0 0 18px;">Welcome to McCulloch, ${esc(name)}.</h1>

            <p style="margin:0 0 20px; color:#4b5563;">Thank you for joining us. For over seventy years our workshop in Beeston has cut, set and finished fine jewellery by hand — and your account is now the home for everything we make with and for you.</p>

            <div style="border-top:1px solid #efe7d8; border-bottom:1px solid #efe7d8; padding:8px 0; margin:28px 0;">
              ${[
                ['Saved pieces', 'Keep the rings and stones you love in one place.'],
                ['Order tracking', 'Follow every commission from bench to hand.'],
                ['Your record', 'A private history of everything we have made for you.'],
                ['Bespoke', 'Bring a sketch, a photograph or an inherited stone — we design around it.'],
              ].map(([t, d]) => `
                <table width="100%" cellpadding="0" cellspacing="0"><tr>
                  <td style="padding:14px 0; border-bottom:1px solid #f5efe3;">
                    <div style="font-weight:600; color:#1a1a1a; font-size:14px; margin-bottom:3px;">${t}</div>
                    <div style="font-size:13.5px; color:#6b7280; line-height:1.6;">${d}</div>
                  </td>
                </tr></table>`).join('')}
            </div>

            <div style="text-align:center; margin:34px 0 10px;">
              <a href="${FRONTEND_URL}/account" style="display:inline-block; background:#C9A96E; color:#ffffff; padding:14px 40px; text-decoration:none; border-radius:4px; font-size:13px; letter-spacing:1.5px; text-transform:uppercase;">Visit your account</a>
            </div>
            <div style="text-align:center;">
              <a href="${FRONTEND_URL}/engagement-rings" style="color:#9a8a70; font-size:13px; text-decoration:none;">Explore the collection</a>
            </div>

            <p style="margin:30px 0 0; color:#6b7280; font-size:14px;">If ever we can help — a question, a repair, a commission — simply reply to this email or contact us at <a href="mailto:${SUPPORT_EMAIL}" style="color:#C9A96E; text-decoration:none;">${SUPPORT_EMAIL}</a>.</p>

          </div>

          ${emailFooter}

        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  const transporter = createTransporter();
  const result = await transporter.sendMail({
    from:    `"${FROM_NAME}" <${FROM_ADDRESS}>`,
    to:      customerEmail,
    subject: 'Welcome to Andrew McCulloch Jewellers',
    html,
    replyTo: SUPPORT_EMAIL,
  });

  logger.info(`Welcome email sent to ${customerEmail}`);
  return result;
};

// ─── Secure viewing (in-shop ID check) ────────────────────────────────────────
// Owner address for viewing requests; falls back to the order-notification address.
const SECURE_VIEWING_OWNER_EMAIL = process.env.SECURE_VIEWING_OWNER_EMAIL || OWNER_ORDER_EMAIL;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Shared shell for the short secure-viewing emails (same look as the welcome email).
const viewingEmailShell = (title, eyebrow, heading, bodyHtml) => `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title}</title></head>
<body style="margin:0; padding:0; background:#f9f6f1; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f9f6f1; padding:32px 16px;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px; background:#ffffff; border-radius:8px; overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,0.06);">
        <tr><td style="padding:0 40px 40px;">
          ${emailHeader}
          <div style="margin-top:34px; color:#374151; font-size:15px; line-height:1.75;">
            <div style="font-size:11px; letter-spacing:3px; color:#C9A96E; text-transform:uppercase; margin-bottom:14px;">${eyebrow}</div>
            <h1 style="font-family:Cambria,'Times New Roman',serif; font-weight:400; font-size:28px; line-height:1.2; color:#1a1a1a; margin:0 0 18px;">${heading}</h1>
            ${bodyHtml}
          </div>
          ${emailFooter}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

const formatViewingDate = (iso) => iso
  ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
  : '';
const appointmentLine = (iso) => iso
  ? `<p style="margin:0 0 16px; color:#1a1a1a; text-align:center;"><span style="color:#9a8a70; font-size:12px; letter-spacing:1px; text-transform:uppercase;">Your appointment</span><br>${esc(formatViewingDate(iso))}</p>`
  : '';

const codeBlock = (code) => `
  <div style="text-align:center; margin:28px 0; padding:22px 0; border-top:1px solid #efe7d8; border-bottom:1px solid #efe7d8;">
    <div style="font-size:11px; letter-spacing:2px; color:#9a8a70; text-transform:uppercase; margin-bottom:8px;">Your reference code</div>
    <div style="font-family:'Courier New',monospace; font-size:30px; letter-spacing:6px; color:#1a1a1a; font-weight:600;">${esc(code)}</div>
  </div>`;

const sendViewingMail = async ({ to, subject, html }) => {
  const transporter = createTransporter();
  const result = await transporter.sendMail({ from: `"${FROM_NAME}" <${FROM_ADDRESS}>`, to, subject, html, replyTo: SUPPORT_EMAIL });
  logger.info(`Secure viewing email "${subject}" sent to ${to}`);
  return result;
};

/** Customer: request received, here is your code. */
const sendViewingRequestReceivedEmail = async ({ email, fullName, code, appointmentDate }) => sendViewingMail({
  to: email,
  subject: `Your McCulloch viewing reference – ${code}`,
  html: viewingEmailShell('Viewing request received', 'Viewing request', `Thank you, ${esc(fullName)}.`, `
    <p style="margin:0 0 16px; color:#4b5563;">We have received your details. A member of our team will check them shortly.</p>
    ${codeBlock(code)}
    ${appointmentLine(appointmentDate)}
    <p style="margin:0 0 16px; color:#4b5563;">Please keep this code to hand. We will email you again as soon as your request has been confirmed.</p>
    <p style="margin:0; color:#6b7280; font-size:13.5px;">We ask every guest for identification before a piece is brought out of the cabinet. It protects our collection and keeps the showroom secure for everyone. Your details are kept private, and your ID number and photos are deleted automatically 12 months after your visit.</p>`),
});

/** Owner: a new request is waiting. Deliberately no ID number or photos in the email. */
const sendViewingRequestOwnerEmail = async ({ fullName, email, phone, idType, code, appointmentDate, createdAt }) => {
  const when = new Date(createdAt || Date.now()).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const row = (k, v) => `<tr><td style="padding:8px 0; color:#9a8a70; font-size:12px; letter-spacing:1px; text-transform:uppercase; width:120px;">${k}</td><td style="padding:8px 0; color:#1a1a1a; font-size:14.5px;">${esc(v) || '—'}</td></tr>`;
  return sendViewingMail({
    to: SECURE_VIEWING_OWNER_EMAIL,
    subject: `New viewing request ${code} – ${fullName}`,
    html: viewingEmailShell('New viewing request', 'Action needed', 'New viewing request', `
      ${codeBlock(code)}
      <table width="100%" cellpadding="0" cellspacing="0">
        ${row('Name', fullName)}${row('Appointment', formatViewingDate(appointmentDate))}${row('Email', email)}${row('Phone', phone)}${row('ID type', idType)}${row('Received', when)}
      </table>
      <div style="text-align:center; margin:32px 0 6px;">
        <a href="${FRONTEND_URL}/secure-viewing/admin" style="display:inline-block; background:#C9A96E; color:#ffffff; padding:14px 40px; text-decoration:none; border-radius:4px; font-size:13px; letter-spacing:1.5px; text-transform:uppercase;">Review and approve</a>
      </div>
      <p style="margin:18px 0 0; color:#6b7280; font-size:13px; text-align:center;">The ID number and photos are only shown in the PIN-protected panel.</p>`),
  });
};

/** Customer: approved – they may now view the piece. */
const sendViewingApprovedEmail = async ({ email, fullName, code, appointmentDate }) => sendViewingMail({
  to: email,
  subject: `You're confirmed for your viewing – ${code}`,
  html: viewingEmailShell('Viewing confirmed', 'Confirmed', `You're all set, ${esc(fullName)}.`, `
    <p style="margin:0 0 16px; color:#4b5563;">Thank you for your patience. Your identity has been confirmed and you are now welcome to view pieces from our cabinets.</p>
    ${codeBlock(code)}
    ${appointmentLine(appointmentDate)}
    <p style="margin:0 0 16px; color:#4b5563;">Please show this email or your reference code to a member of our team when you arrive.</p>
    <p style="margin:0; color:#6b7280; font-size:13.5px;">This confirmation is valid until the end of your appointment day.</p>`),
});

/** Customer: not approved – polite, no detail. */
const sendViewingDeclinedEmail = async ({ email, fullName, code }) => sendViewingMail({
  to: email,
  subject: `Your McCulloch viewing request – ${code}`,
  html: viewingEmailShell('Viewing request', 'Viewing request', `Thank you, ${esc(fullName)}.`, `
    <p style="margin:0 0 16px; color:#4b5563;">Unfortunately we were unable to confirm your details on this occasion.</p>
    ${codeBlock(code)}
    <p style="margin:0; color:#4b5563;">Please speak to a member of our team in the showroom, who will be happy to help.</p>`),
});

// ── Contact-page enquiries ──────────────────────────────────────────────────
// The owner's inbox. Deliberately not SUPPORT_EMAIL: on the live server that is still set to
// the old buymediamonds.co.uk mailbox, which the shop does not read.
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || 'has@mccullochjewellers.co.uk';

// "2027-01-08", "11:00" -> "Friday 8 January 2027 at 11:00 am"
const formatAppointment = ({ date, time }) => {
  const d = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const [h, m] = String(time).split(':').map(Number);
  return `${d.replace(',', '')} at ${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};

/** Shop: a customer sent the contact form. Reply goes straight to the customer. */
const sendContactEnquiryEmail = async ({ name, email, phone, subject, message, newsletter, appointment }) => {
  const row = (k, v) => `<tr><td style="padding:8px 0; color:#9a8a70; font-size:12px; letter-spacing:1px; text-transform:uppercase; width:120px; vertical-align:top;">${k}</td><td style="padding:8px 0; color:#1a1a1a; font-size:14.5px;">${esc(v) || '—'}</td></tr>`;
  const when = new Date().toLocaleString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const slot = appointment ? formatAppointment(appointment) : '';
  const transporter = createTransporter();
  const result = await transporter.sendMail({
    from: `"${FROM_NAME}" <${FROM_ADDRESS}>`,
    to: CONTACT_EMAIL,
    replyTo: `"${String(name).replace(/["\r\n]/g, '')}" <${email}>`,
    subject: appointment ? `Appointment request – ${name} – ${slot}` : `Website enquiry (${subject}) – ${name}`,
    html: viewingEmailShell(appointment ? 'Appointment request' : 'Website enquiry', appointment ? 'Appointment request' : 'Website enquiry', esc(appointment ? slot : subject), `
      <table width="100%" cellpadding="0" cellspacing="0">
        ${appointment ? row('Requested', slot) + row('For', appointment.service) : ''}${row('Name', name)}${row('Email', email)}${row('Phone', phone)}${appointment ? '' : row('Subject', subject)}${row('Received', when)}${row('Newsletter', newsletter ? 'Yes, keep them posted' : 'No')}
      </table>
      ${message ? `<div style="margin:22px 0 0; padding:18px 20px; background:#f9f6f1; border-radius:4px; color:#1a1a1a; font-size:14.5px; line-height:1.7; white-space:pre-wrap;">${esc(message)}</div>` : ''}
      <p style="margin:18px 0 0; color:#6b7280; font-size:13px;">${appointment ? `The time is not booked until you confirm it. Reply to this email or call ${esc(name)} on ${esc(phone)} to confirm or offer another time.` : `Reply to this email to answer ${esc(name)} directly.`}</p>`),
    text: appointment
      ? `Appointment request\n\nRequested: ${slot}\nFor: ${appointment.service}\nName: ${name}\nEmail: ${email}\nPhone: ${phone}\nReceived: ${when}\n\n${message || '(no notes)'}\n\nNot booked until you confirm it with the customer.`
      : `Website enquiry (${subject})\n\nName: ${name}\nEmail: ${email}\nPhone: ${phone || '-'}\nReceived: ${when}\nNewsletter: ${newsletter ? 'yes' : 'no'}\n\n${message}`,
  });
  logger.info(`${appointment ? 'Appointment request' : 'Contact enquiry'} from ${email} sent to ${CONTACT_EMAIL}`);
  return result;
};

/** Customer: we have your appointment request (not yet a confirmed booking). */
const sendAppointmentAckEmail = async ({ name, email, appointment }) => {
  const slot = formatAppointment(appointment);
  const first = String(name).trim().split(/\s+/)[0];
  const transporter = createTransporter();
  const result = await transporter.sendMail({
    from: `"${FROM_NAME}" <${FROM_ADDRESS}>`,
    to: email,
    replyTo: CONTACT_EMAIL,
    subject: 'We have your appointment request – Andrew McCulloch Jewellers',
    html: viewingEmailShell('Appointment request', 'Appointment request', `Thank you, ${esc(first)}.`, `
      <p style="margin:0 0 16px; color:#4b5563;">We have received your request for:</p>
      <p style="margin:0 0 6px; color:#1a1a1a; font-size:17px;">${esc(slot)}</p>
      <p style="margin:0 0 20px; color:#6b7280;">${esc(appointment.service)}</p>
      <p style="margin:0 0 16px; color:#4b5563;">This is not yet a confirmed booking. We will contact you within one working day to confirm the time, or to suggest another if it is taken.</p>
      <p style="margin:0; color:#4b5563;">Andrew McCulloch Jewellers, 7 The Square, Beeston, Nottingham NG9 2JG<br />0115 925 7552 · <a href="mailto:${CONTACT_EMAIL}" style="color:#C9A96E; text-decoration:none;">${CONTACT_EMAIL}</a></p>`),
    text: `Thank you, ${first}.\n\nWe have received your appointment request for ${slot} (${appointment.service}).\nThis is not yet a confirmed booking. We will contact you within one working day to confirm the time, or to suggest another.\n\nAndrew McCulloch Jewellers, 7 The Square, Beeston, Nottingham NG9 2JG\n0115 925 7552 · ${CONTACT_EMAIL}`,
  });
  logger.info(`Appointment acknowledgement sent to ${email}`);
  return result;
};

/** Shop: someone signed up in the footer for new pieces and private viewings. */
const sendNewsletterSignupEmail = async ({ email }) => {
  const when = new Date().toLocaleString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const transporter = createTransporter();
  const result = await transporter.sendMail({
    from: `"${FROM_NAME}" <${FROM_ADDRESS}>`,
    to: CONTACT_EMAIL,
    replyTo: email,
    subject: `Newsletter sign-up – ${email}`,
    html: viewingEmailShell('Newsletter sign-up', 'Website sign-up', 'New pieces and private viewings', `
      <p style="margin:0 0 12px; color:#4b5563;"><b>${esc(email)}</b> asked to hear about new pieces and private viewings.</p>
      <p style="margin:0; color:#6b7280; font-size:13px;">Signed up ${esc(when)} from the website footer. Add them to your mailing list.</p>`),
    text: `Newsletter sign-up: ${email} (${when}). Add them to your mailing list.`,
  });
  logger.info(`Newsletter sign-up ${email} sent to ${CONTACT_EMAIL}`);
  return result;
};

// Account email confirmation. Proves the signer-up controls the address before any
// guest orders, appointments or pieces recorded under that email are shown to them.
const sendEmailVerificationEmail = async (customerEmail, firstName, token) => {
  const link = `${FRONTEND_URL.replace(/\/$/, '')}/verify-email?token=${encodeURIComponent(token)}`;
  const body = `
    <p style="margin:0 0 18px;">Hello${firstName ? ' ' + esc(String(firstName).trim()) : ''},</p>
    <p style="margin:0 0 22px;">Please confirm that this is your email address. Once you do, any orders, appointments and pieces we hold under it will appear in your account.</p>
    <p style="margin:0 0 26px;"><a href="${esc(link)}" style="display:inline-block; padding:14px 28px; background:#1a1a1a; color:#ffffff; text-decoration:none; letter-spacing:2px; text-transform:uppercase; font-size:12px;">Confirm my email</a></p>
    <p style="margin:0; color:#6b7280; font-size:13px;">This link works for 24 hours. If you did not create an account with us, you can ignore this email.</p>`;
  const transporter = createTransporter();
  const result = await transporter.sendMail({
    from:    `"${FROM_NAME}" <${FROM_ADDRESS}>`,
    to:      customerEmail,
    subject: 'Please confirm your email address',
    html:    viewingEmailShell('Confirm your email', 'Your account', 'Confirm your email address', body),
    replyTo: SUPPORT_EMAIL,
  });
  logger.info(`Verification email sent to ${customerEmail}`);
  return result;
};

// Live chat: staff replied while the visitor was away from the site. The link reopens the
// conversation in the chat window (the resume key is exchanged for a token on that device).
const sendChatReplyEmail = async ({ to, name, replyText, chatId, resumeKey }) => {
  const base = FRONTEND_URL.replace(/\/$/, '');
  const link = `${base}/?chat=${encodeURIComponent(chatId)}&resume=${encodeURIComponent(resumeKey)}`;
  const first = String(name || '').trim().split(/\s+/)[0];
  const text = String(replyText || '').trim();
  const quote = text
    ? `<p style="margin:0 0 22px; padding:14px 18px; border-left:2px solid #C9A96E; background:#faf8f4; white-space:pre-wrap;">${esc(text.length > 1200 ? text.slice(0, 1200) + '…' : text)}</p>`
    : `<p style="margin:0 0 22px;">We have sent you a photograph.</p>`;
  const body = `
    <p style="margin:0 0 18px;">Hello${first && first !== 'Guest' ? ' ' + esc(first) : ''},</p>
    <p style="margin:0 0 18px;">We have replied to your message on our website:</p>
    ${quote}
    <p style="margin:0 0 26px;"><a href="${esc(link)}" style="display:inline-block; padding:14px 28px; background:#1a1a1a; color:#ffffff; text-decoration:none; letter-spacing:2px; text-transform:uppercase; font-size:12px;">Continue the conversation</a></p>
    <p style="margin:0; color:#6b7280; font-size:13px;">You can also simply reply to this email. The link works for 30 days.</p>`;
  const transporter = createTransporter();
  const result = await transporter.sendMail({
    from:    `"${FROM_NAME}" <${FROM_ADDRESS}>`,
    to,
    subject: 'McCulloch has replied to your message',
    html:    viewingEmailShell('We have replied', 'Live chat', 'We have replied to your message', body),
    replyTo: SUPPORT_EMAIL,
  });
  logger.info('Chat reply email sent');
  return result;
};

module.exports = {
  sendChatReplyEmail,
  sendEmailVerificationEmail,
  sendContactEnquiryEmail, sendAppointmentAckEmail, sendNewsletterSignupEmail,
  sendOrderConfirmationEmail, sendOwnerOrderNotificationEmail, sendOrderStatusUpdateEmail, sendWelcomeEmail,
  sendViewingRequestReceivedEmail, sendViewingRequestOwnerEmail, sendViewingApprovedEmail, sendViewingDeclinedEmail,
};
