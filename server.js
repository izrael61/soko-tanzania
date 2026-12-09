// server.js — Seva Kuu ya SOKO Tanzania (Node.js + Express + Neon PostgreSQL)
// Weka DATABASE_URL_POOLED yako kwenye faili la .env (usiweke nenosiri moja kwa moja kwenye msimbo)

import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import pg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.static(__dirname));

// Tumia DATABASE_URL_POOLED kutoka Neon kwa kasi na uwezo wa kupokea maombi mengi
const connectionString = process.env.DATABASE_URL_POOLED || process.env.DATABASE_URL;

if (!connectionString) {
  console.error('HITILAFU: Tafadhali weka DATABASE_URL_POOLED kwenye faili la .env');
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString,
  ssl: { rejectUnauthorized: false }
});

const PAYMENT_WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || 'badilisha_siri_ya_webhook';
const PAYMENT_API_URL = process.env.PAYMENT_API_URL || '';
const PAYMENT_API_KEY = process.env.PAYMENT_API_KEY || '';
const PUBLIC_SERVER_URL = process.env.PUBLIC_SERVER_URL || `http://localhost:${process.env.PORT || 4000}`;

function normalizeTzMsisdn(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('255') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 10) return '255' + digits.slice(1);
  if (digits.length === 9) return '255' + digits;
  return digits;
}

// 1. HAKIKI AFYA YA SEVA NA HIFADHIDATA (HEALTH CHECK)
app.get('/api/health', async (_req, res) => {
  try {
    const result = await pool.query('SELECT NOW() AS server_time');
    res.json({
      status: 'OK',
      message: 'Seva ya SOKO imeunganishwa na Neon PostgreSQL kikamilifu!',
      serverTime: result.rows[0].server_time
    });
  } catch (err) {
    res.status(500).json({ status: 'ERROR', error: err.message });
  }
});

// 2. BOOTSTRAP: VUTA DATA ZOTE ZA SOKO KWENDA KWENYE TOVUTI (index.html)
app.get('/api/soko/bootstrap', async (_req, res) => {
  try {
    const [traders, products, orders, inquiries, reviews, sales, expenses, ads] = await Promise.all([
      pool.query('SELECT id, business_name AS "businessName", trader_type AS "traderType", full_name AS "fullName", phone, whatsapp, email, region, district, address, description, verified, is_demo AS "isDemo", created_at AS "createdAt" FROM traders ORDER BY created_at DESC'),
      pool.query('SELECT id, trader_id AS "traderId", name, category, price, unit, stock, min_order AS "minOrder", published, artwork_seed AS "artworkSeed", media_note AS "mediaNote", description, is_demo AS "isDemo", created_at AS "createdAt" FROM products ORDER BY created_at DESC'),
      pool.query('SELECT id, trader_id AS "traderId", product_id AS "productId", product_name AS "productName", unit_price AS "unitPrice", quantity, total_amount AS "totalAmount", customer_name AS "customerName", customer_phone AS "customerPhone", customer_email AS "customerEmail", region, district, address, instructions, payment_method AS "paymentMethod", status, is_demo AS "isDemo", created_at AS "createdAt" FROM orders ORDER BY created_at DESC'),
      pool.query('SELECT id, trader_id AS "traderId", product_id AS "productId", product_name AS "productName", sender_name AS "senderName", sender_phone AS "senderPhone", message, reply, is_demo AS "isDemo", created_at AS "createdAt" FROM inquiries ORDER BY created_at DESC'),
      pool.query('SELECT id, product_id AS "productId", author, rating, comment, created_at AS "createdAt" FROM reviews ORDER BY created_at DESC'),
      pool.query('SELECT id, trader_id AS "traderId", description, amount, sale_date::text AS "date" FROM sales ORDER BY sale_date DESC'),
      pool.query('SELECT id, trader_id AS "traderId", category, description, amount, expense_date::text AS "date" FROM expenses ORDER BY expense_date DESC'),
      pool.query('SELECT id, trader_id AS "traderId", business_name AS "businessName", title, tagline, category, product_id AS "productId", image_count AS "imageCount", video_count AS "videoCount", video_minutes AS "videoMinutes", total_cost AS "totalCost", campaign_status AS "status", payment_status AS "paymentStatus", expires_at::text AS "expiresAt", is_demo AS "isDemo" FROM ad_campaigns ORDER BY created_at DESC')
    ]);

    res.json({
      traders: traders.rows,
      products: products.rows.map(p => ({ ...p, price: Number(p.price) })),
      orders: orders.rows.map(o => ({ ...o, unitPrice: Number(o.unitPrice), totalAmount: Number(o.totalAmount) })),
      inquiries: inquiries.rows,
      reviews: reviews.rows,
      sales: sales.rows.map(s => ({ ...s, amount: Number(s.amount) })),
      expenses: expenses.rows.map(e => ({ ...e, amount: Number(e.amount) })),
      ads: ads.rows.map(a => ({ ...a, totalCost: Number(a.totalCost) }))
    });
  } catch (err) {
    console.error('Bootstrap error:', err);
    res.status(500).json({ error: 'Imeshindwa kuvuta data kutoka hifadhidata.' });
  }
});

// 3. SAWAZISHA MABADILIKO KUTOKA KWENYE TOVUTI (SYNC SNAPSHOT)
app.post('/api/soko/sync-snapshot', async (req, res) => {
  const client = await pool.connect();
  try {
    const { traders = [], products = [], orders = [], inquiries = [], reviews = [], sales = [], expenses = [], ads = [] } = req.body || {};
    await client.query('BEGIN');

    for (const t of traders) {
      await client.query(
        `INSERT INTO traders (id, business_name, trader_type, full_name, phone, whatsapp, email, region, district, address, description, verified, password_hash, is_demo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (id) DO UPDATE SET
           business_name = EXCLUDED.business_name,
           trader_type = EXCLUDED.trader_type,
           phone = EXCLUDED.phone,
           address = EXCLUDED.address,
           description = EXCLUDED.description,
           password_hash = EXCLUDED.password_hash,
           updated_at = NOW()`,
        [t.id, t.businessName, t.traderType, t.fullName, t.phone, t.whatsapp, t.email || '', t.region, t.district, t.address, t.description || '', Boolean(t.verified), t.passwordHash || 'hash_pending', Boolean(t.isDemo)]
      );
    }

    for (const p of products) {
      await client.query(
        `INSERT INTO products (id, trader_id, name, category, price, unit, stock, min_order, published, artwork_seed, media_note, description, is_demo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           category = EXCLUDED.category,
           price = EXCLUDED.price,
           unit = EXCLUDED.unit,
           stock = EXCLUDED.stock,
           min_order = EXCLUDED.min_order,
           published = EXCLUDED.published,
           description = EXCLUDED.description,
           updated_at = NOW()`,
        [p.id, p.traderId, p.name, p.category, Number(p.price), p.unit, Number(p.stock), Number(p.minOrder), Boolean(p.published), Number(p.artworkSeed || 1), p.mediaNote || '', p.description, Boolean(p.isDemo)]
      );
    }

    for (const o of orders) {
      await client.query(
        `INSERT INTO orders (id, trader_id, product_id, product_name, unit_price, quantity, total_amount, customer_name, customer_phone, customer_email, region, district, address, instructions, payment_method, status, is_demo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           updated_at = NOW()`,
        [o.id, o.traderId, o.productId, o.productName, Number(o.unitPrice), Number(o.quantity), Number(o.totalAmount), o.customerName, o.customerPhone, o.customerEmail || '', o.region, o.district, o.address, o.instructions || '', o.paymentMethod, o.status, Boolean(o.isDemo)]
      );
    }

    for (const inq of inquiries) {
      await client.query(
        `INSERT INTO inquiries (id, trader_id, product_id, product_name, sender_name, sender_phone, message, reply, is_demo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (id) DO UPDATE SET reply = EXCLUDED.reply`,
        [inq.id, inq.traderId, inq.productId, inq.productName, inq.senderName, inq.senderPhone, inq.message, inq.reply || '', Boolean(inq.isDemo)]
      );
    }

    for (const r of reviews) {
      await client.query(
        `INSERT INTO reviews (id, product_id, author, rating, comment)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (id) DO NOTHING`,
        [r.id, r.productId, r.author, Number(r.rating), r.comment]
      );
    }

    for (const s of sales) {
      await client.query(
        `INSERT INTO sales (id, trader_id, description, amount, sale_date)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (id) DO NOTHING`,
        [s.id, s.traderId, s.description, Number(s.amount), s.date || new Date().toISOString().slice(0, 10)]
      );
    }

    for (const ex of expenses) {
      await client.query(
        `INSERT INTO expenses (id, trader_id, category, description, amount, expense_date)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (id) DO NOTHING`,
        [ex.id, ex.traderId, ex.category, ex.description, Number(ex.amount), ex.date || new Date().toISOString().slice(0, 10)]
      );
    }

    for (const ad of ads) {
      const calcCost = (Number(ad.imageCount || 0) * 500) + (Number(ad.videoCount || 0) * Number(ad.videoMinutes || 0) * 1000);
      await client.query(
        `INSERT INTO ad_campaigns (id, trader_id, business_name, title, tagline, category, product_id, image_count, video_count, video_minutes, total_cost, payment_reference, payment_status, campaign_status, is_demo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         ON CONFLICT (id) DO UPDATE SET
           title = EXCLUDED.title,
           tagline = EXCLUDED.tagline,
           category = EXCLUDED.category,
           image_count = EXCLUDED.image_count,
           video_count = EXCLUDED.video_count,
           video_minutes = EXCLUDED.video_minutes,
           total_cost = EXCLUDED.total_cost,
           payment_reference = COALESCE(ad_campaigns.payment_reference, EXCLUDED.payment_reference)`,
        [ad.id, ad.traderId, ad.businessName, ad.title, ad.tagline, ad.category, ad.productId || null, Number(ad.imageCount || 0), Number(ad.videoCount || 0), Number(ad.videoMinutes || 0), calcCost, ad.paymentReference || `REF-${ad.id}`, ad.paymentStatus || 'INASUBIRI_MALIPO', ad.status || 'HAIJAWASHWA', Boolean(ad.isDemo)]
      );
    }

    await client.query('COMMIT');
    res.json({ ok: true, syncedAt: new Date().toISOString() });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Sync snapshot error:', err);
    res.status(500).json({ error: 'Imeshindwa kusawazisha data na hifadhidata.' });
  } finally {
    client.release();
  }
});

// 3B. ANZISHA MALIPO YA TANGAZO KWA SIMU (AUTO-PAY USSD PUSH)
app.post('/api/ads/initiate-payment', async (req, res) => {
  try {
    const {
      campaignId,
      traderId,
      businessName,
      title,
      tagline,
      category,
      productId,
      imageCount = 0,
      videoCount = 0,
      videoMinutes = 0,
      payerPhone,
      provider = 'AUTO_PAY_TZ'
    } = req.body || {};

    const normalizedPhone = normalizeTzMsisdn(payerPhone);
    if (!normalizedPhone) {
      return res.status(400).json({ error: 'Weka namba sahihi ya simu ya malipo (mf. 0712345678 au 255712345678).' });
    }

    const imgs = Math.max(0, Math.floor(Number(imageCount || 0)));
    const vids = Math.max(0, Math.floor(Number(videoCount || 0)));
    const mins = Math.max(0, Math.floor(Number(videoMinutes || 0)));
    const totalCost = (imgs * 500) + (vids * mins * 1000);

    if (totalCost <= 0) {
      return res.status(400).json({ error: 'Gharama ya tangazo lazima izidi TZS 0.' });
    }

    const id = campaignId || `ADV-${Date.now()}`;
    const paymentReference = `PAY-SOKO-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;

    await pool.query(
      `INSERT INTO ad_campaigns (
         id, trader_id, business_name, title, tagline, category, product_id,
         image_count, video_count, video_minutes, total_cost,
         payment_reference, payment_provider, payment_status, campaign_status
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'INASUBIRI_MALIPO','HAIJAWASHWA')
       ON CONFLICT (id) DO UPDATE SET
         total_cost = EXCLUDED.total_cost,
         payment_reference = EXCLUDED.payment_reference,
         payment_provider = EXCLUDED.payment_provider,
         payment_status = 'INASUBIRI_MALIPO',
         campaign_status = 'HAIJAWASHWA'`,
      [id, traderId, businessName || 'Mfanyabiashara wa SOKO', title, tagline, category, productId || null, imgs, vids, mins, totalCost, paymentReference, provider]
    );

    let gatewayStatus = 'PENDING_USSD_PUSH';
    let gatewayMessage = 'Ombi la malipo limeandaliwa. Weka PIN yako kwenye simu ili kukamilisha.';

    // Iwapo umeweka PAYMENT_API_URL na PAYMENT_API_KEY kwenye .env, tuma ombi moja kwa moja kwa mtoa huduma
    if (PAYMENT_API_URL && PAYMENT_API_KEY) {
      const gatewayRes = await fetch(PAYMENT_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${PAYMENT_API_KEY}`
        },
        body: JSON.stringify({
          reference: paymentReference,
          amount: totalCost,
          currency: 'TZS',
          phone: normalizedPhone,
          provider,
          callbackUrl: `${PUBLIC_SERVER_URL}/api/webhooks/mobile-money`,
          narration: `Malipo ya Tangazo la SOKO: ${title || id}`
        })
      });
      const gatewayData = await gatewayRes.json().catch(() => ({}));
      if (!gatewayRes.ok) {
        return res.status(502).json({
          error: gatewayData.message || 'Mtoa huduma wa malipo amekataa ombi la USSD Push.',
          paymentReference
        });
      }
      gatewayStatus = gatewayData.status || 'PENDING_USSD_PUSH';
      gatewayMessage = gatewayData.message || gatewayMessage;
    }

    res.status(201).json({
      ok: true,
      campaignId: id,
      paymentReference,
      totalCost,
      phone: normalizedPhone,
      paymentStatus: 'INASUBIRI_MALIPO',
      campaignStatus: 'HAIJAWASHWA',
      gatewayStatus,
      message: gatewayMessage
    });
  } catch (err) {
    console.error('Initiate ad auto-pay error:', err);
    res.status(500).json({ error: 'Hitilafu wakati wa kuanzisha malipo ya kiotomatiki.' });
  }
});

// 3C. ANGALIA HALI YA MALIPO YA TANGAZO KWA KUMBUKUMBU (POLLING)
app.get('/api/ads/:reference/status', async (req, res) => {
  try {
    const { reference } = req.params;
    const result = await pool.query(
      `SELECT id, payment_reference AS "paymentReference", total_cost AS "totalCost",
              payment_status AS "paymentStatus", campaign_status AS "campaignStatus",
              expires_at::text AS "expiresAt"
       FROM ad_campaigns
       WHERE payment_reference = $1`,
      [reference]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Kumbukumbu ya malipo haikupatikana.' });
    }
    const row = result.rows[0];
    res.json({ ...row, totalCost: Number(row.totalCost) });
  } catch (err) {
    console.error('Ad payment status check error:', err);
    res.status(500).json({ error: 'Imeshindwa kuhakiki hali ya malipo.' });
  }
});

// 4. WEBHOOK YA MALIPO YA KIOTOMATIKI (MOBILE MONEY AUTO-PAY)
app.post('/api/webhooks/mobile-money', async (req, res) => {
  try {
    const signature = String(req.headers['x-webhook-signature'] || '');
    const rawBody = req.rawBody ? req.rawBody : JSON.stringify(req.body || {});
    const expectedSig = crypto
      .createHmac('sha256', PAYMENT_WEBHOOK_SECRET)
      .update(rawBody)
      .digest('hex');

    if (!signature || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSig))) {
      return res.status(403).json({ error: 'Saini ya Webhook imekataliwa.' });
    }

    const { reference, status, amountPaid } = req.body || {};
    if (!reference) {
      return res.status(400).json({ error: 'Kumbukumbu ya malipo (reference) inahitajika.' });
    }

    if (status === 'SUCCESS' || status === 'PAID') {
      const updated = await pool.query(
        `UPDATE ad_campaigns
         SET payment_status = 'IMELIPWA',
             campaign_status = 'Linatumika',
             expires_at = NOW() + INTERVAL '30 days'
         WHERE payment_reference = $1 AND total_cost <= $2
         RETURNING id, trader_id, title, total_cost`,
        [reference, Number(amountPaid || 0)]
      );

      if (updated.rows.length === 0) {
        return res.status(404).json({ error: 'Kampeni haikupatikana au kiasi kilicholipwa hakitoshi.' });
      }
    } else if (status === 'FAILED' || status === 'CANCELLED') {
      await pool.query(
        `UPDATE ad_campaigns
         SET payment_status = 'IMESHINDIKANA',
             campaign_status = 'HAIJAWASHWA'
         WHERE payment_reference = $1`,
        [reference]
      );
    }

    res.json({ received: true, reference, status });
  } catch (err) {
    console.error('Webhook processing error:', err);
    res.status(500).json({ error: 'Hitilafu wakati wa kuchakata Webhook.' });
  }
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`Seva ya SOKO inafanya kazi kwenye bandari (Port) ${PORT}`);
  console.log(`Fungua tovuti yako hapa: http://localhost:${PORT}`);
});