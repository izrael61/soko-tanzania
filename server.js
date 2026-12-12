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
app.disable('x-powered-by');

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'https://soko-fsen.onrender.com,http://localhost:4000')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
    return cb(new Error('Origin not allowed by CORS'));
  },
  credentials: true
}));

app.use(express.json({ limit: '1mb' }));
app.use(express.static(__dirname));

const connectionString = process.env.DATABASE_URL_POOLED || process.env.DATABASE_URL;
const pool = connectionString
  ? new pg.Pool({ connectionString, ssl: { rejectUnauthorized: false } })
  : null;

const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const PAYMENT_WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || '';
const PUBLIC_SERVER_URL =
  process.env.PUBLIC_SERVER_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  'https://soko-fsen.onrender.com';

const CLICKPESA_CLIENT_ID = process.env.CLICKPESA_CLIENT_ID || '';
const CLICKPESA_API_KEY = process.env.CLICKPESA_API_KEY || '';
const CLICKPESA_TOKEN_URL = process.env.CLICKPESA_TOKEN_URL || 'https://api.clickpesa.com/third-parties/authenticate';
const CLICKPESA_USSD_URL = process.env.CLICKPESA_USSD_URL || 'https://api.clickpesa.com/third-parties/payments/initiate-ussd-push-request';

function hashPasswordScrypt(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPasswordHash(plainOrLegacy, storedHash) {
  if (!storedHash || !plainOrLegacy) return false;
  if (storedHash.startsWith('scrypt$')) {
    const [, salt, originalHex] = storedHash.split('$');
    const derivedBuf = crypto.scryptSync(String(plainOrLegacy), salt, 64);
    const origBuf = Buffer.from(originalHex, 'hex');
    return derivedBuf.length === origBuf.length && crypto.timingSafeEqual(derivedBuf, origBuf);
  }
  const sha256Hex = crypto
    .createHash('sha256')
    .update('SOKO_TZ_SALT_2026::' + String(plainOrLegacy))
    .digest('hex');
  return sha256Hex === storedHash;
}

function signSessionToken(traderId) {
  const exp = Date.now() + 24 * 60 * 60 * 1000;
  const payload = Buffer.from(JSON.stringify({ traderId, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(req) {
  const cookieHeader = String(req.headers.cookie || '');
  const match = cookieHeader.match(/(?:^|;\s*)soko_session=([^;]+)/);
  if (!match) return null;
  const [payload, sig] = match[1].split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.traderId || Date.now() > Number(data.exp)) return null;
    return data.traderId;
  } catch {
    return null;
  }
}

function setSessionCookie(res, traderId) {
  const token = signSessionToken(traderId);
  const secureFlag = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `soko_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400${secureFlag}`);
}

function makeClickPesaRef(prefix = 'SK') {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}${ts}${rand}`.replace(/[^A-Z0-9]/g, '').slice(0, 20);
}

function normalizeTzMsisdn(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('255') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 10) return '255' + digits.slice(1);
  if (digits.length === 9) return '255' + digits;
  return digits;
}

async function sendOtpCode({ phone, email, code }) {
  if (process.env.OTP_DELIVERY_URL) {
    await fetch(process.env.OTP_DELIVERY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.OTP_DELIVERY_TOKEN ? { Authorization: `Bearer ${process.env.OTP_DELIVERY_TOKEN}` } : {})
      },
      body: JSON.stringify({
        phone,
        email: email || 'augustinboniphace@gmail.com',
        code,
        sender: 'SOKO Tanzania'
      })
    });
  }
}

async function getClickPesaBearerToken() {
  const res = await fetch(CLICKPESA_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'client-id': CLICKPESA_CLIENT_ID,
      'api-key': CLICKPESA_API_KEY
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.token) {
    throw new Error(data.message || 'Imeshindwa kupata ClickPesa Bearer Token.');
  }
  return String(data.token).replace(/^Bearer\s+/i, '');
}

const rateBuckets = new Map();
function limitRequests(keyPrefix, maxPerWindow, windowMs) {
  return (req, res, next) => {
    const ip = req.ip || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    const entry = rateBuckets.get(key) || { count: 0, resetAt: now + windowMs };
    if (now > entry.resetAt) {
      entry.count = 0;
      entry.resetAt = now + windowMs;
    }
    entry.count += 1;
    rateBuckets.set(key, entry);
    if (entry.count > maxPerWindow) {
      return res.status(429).json({ error: 'Maombi mengi sana. Jaribu tena baadaye.' });
    }
    next();
  };
}

const verificationCodes = new Map();

app.post('/api/auth/request-code', limitRequests('otp', 8, 15 * 60 * 1000), async (req, res) => {
  const phone = String(req.body?.phone || '').replace(/\D/g, '');
  const email = String(req.body?.email || '').trim();
  if (phone.length < 9) {
    return res.status(400).json({ error: 'Namba ya simu si sahihi.' });
  }
  const code = String(crypto.randomInt(100000, 999999));
  verificationCodes.set(phone, { code, expiresAt: Date.now() + 10 * 60 * 1000 });

  try {
    await sendOtpCode({ phone, email, code });
  } catch (err) {
    console.error('OTP delivery error:', err.message);
  }

  const responseBody = { ok: true, message: 'Msimbo wa uthibitisho umetumwa.' };
  if (process.env.NODE_ENV !== 'production' && !process.env.OTP_DELIVERY_URL) {
    responseBody.devCode = code;
  }
  res.json(responseBody);
});

app.post('/api/auth/verify-register', limitRequests('verify', 12, 15 * 60 * 1000), async (req, res) => {
  if (!pool) return res.status(500).json({ error: 'Hifadhidata haijaunganishwa.' });

  const { phone, code, trader } = req.body || {};
  const cleanPhone = String(phone || '').replace(/\D/g, '');
  const record = verificationCodes.get(cleanPhone);

  if (!record || Date.now() > record.expiresAt || record.code !== String(code || '').trim()) {
    return res.status(400).json({ error: 'Msimbo wa uthibitisho si sahihi au umeisha muda wake.' });
  }
  verificationCodes.delete(cleanPhone);

  try {
    const id = `TRD-${Date.now()}`;
    const storedHash = trader.passwordHash?.startsWith('scrypt$')
      ? trader.passwordHash
      : hashPasswordScrypt(trader.password || crypto.randomBytes(12).toString('hex'));

    await pool.query(
      `INSERT INTO traders (id, business_name, trader_type, full_name, phone, whatsapp, email, region, district, address, verified, password_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11)
       ON CONFLICT (phone) DO NOTHING`,
      [
        id,
        trader.businessName,
        trader.traderType || 'Muuzaji wa Rejareja',
        trader.fullName,
        trader.phone,
        cleanPhone.startsWith('0') ? '255' + cleanPhone.slice(1) : cleanPhone,
        trader.email || 'augustinboniphace@gmail.com',
        trader.region || 'Dodoma',
        trader.district || 'Dodoma Mjini',
        trader.address || '1st Floor, Atiman Inn Building, Plot No. 6 Block F, Mpwapwa Road/Jamhuri Street, Dodoma',
        storedHash
      ]
    );
    setSessionCookie(res, id);
    res.status(201).json({ ok: true, id });
  } catch (err) {
    console.error('Verify register error:', err);
    res.status(500).json({ error: 'Imeshindwa kukamilisha usajili.' });
  }
});

app.post('/api/auth/login', limitRequests('login', 15, 15 * 60 * 1000), async (req, res) => {
  if (!pool) return res.status(500).json({ error: 'Hifadhidata haijaunganishwa.' });
  const { phone, password } = req.body || {};
  try {
    const result = await pool.query(
      `SELECT id, business_name AS "businessName", trader_type AS "traderType", full_name AS "fullName",
              phone, whatsapp, email, region, district, address, description, verified, password_hash AS "passwordHash"
       FROM traders WHERE phone = $1 LIMIT 1`,
      [String(phone || '').trim()]
    );
    const trader = result.rows[0];
    if (!trader || !verifyPasswordHash(password, trader.passwordHash)) {
      return res.status(401).json({ error: 'Namba ya simu au nenosiri si sahihi.' });
    }
    setSessionCookie(res, trader.id);
    const { passwordHash, ...safeTrader } = trader;
    res.json({ ok: true, trader: safeTrader });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/health', async (_req, res) => {
  if (!pool) return res.status(500).json({ status: 'ERROR', error: 'DATABASE_URL haijawekwa.' });
  try {
    await pool.query('SELECT 1');
    res.json({
      status: 'OK',
      owner: 'Boniphace Augustine',
      office: '1st Floor, Atiman Inn Building, Plot No. 6 Block F, Mpwapwa Road/Jamhuri Street, Dodoma',
      contact: 'augustinboniphace@gmail.com / 0785322981'
    });
  } catch (err) {
    res.status(500).json({ status: 'ERROR', error: err.message });
  }
});

app.get('/api/soko/bootstrap', async (_req, res) => {
  if (!pool) return res.status(500).json({ error: 'DATABASE_URL haijawekwa.' });
  try {
    const [traders, products, orders, reviews, ads] = await Promise.all([
      pool.query('SELECT id, business_name AS "businessName", trader_type AS "traderType", full_name AS "fullName", phone, whatsapp, email, region, district, address, description, verified, is_demo AS "isDemo" FROM traders ORDER BY created_at DESC'),
      pool.query('SELECT id, trader_id AS "traderId", name, category, price, unit, stock, min_order AS "minOrder", published, artwork_seed AS "artworkSeed", description FROM products ORDER BY created_at DESC'),
      pool.query('SELECT id, trader_id AS "traderId", product_id AS "productId", product_name AS "productName", unit_price AS "unitPrice", quantity, total_amount AS "totalAmount", customer_name AS "customerName", customer_phone AS "customerPhone", region, district, address, payment_method AS "paymentMethod", status, created_at AS "createdAt" FROM orders ORDER BY created_at DESC'),
      pool.query('SELECT id, product_id AS "productId", author, rating, comment FROM reviews ORDER BY created_at DESC'),
      pool.query(`SELECT id, trader_id AS "traderId", business_name AS "businessName", title, tagline, category, product_id AS "productId", image_count AS "imageCount", video_count AS "videoCount", video_minutes AS "videoMinutes", total_cost AS "totalCost", payment_reference AS "paymentReference", campaign_status AS "status", payment_status AS "paymentStatus", expires_at::text AS "expiresAt" FROM ad_campaigns WHERE id NOT IN ('ADV-501', 'ADV-502') ORDER BY created_at DESC`)
    ]);
    res.json({
      traders: traders.rows,
      products: products.rows.map(p => ({ ...p, price: Number(p.price) })),
      orders: orders.rows.map(o => ({ ...o, unitPrice: Number(o.unitPrice), totalAmount: Number(o.totalAmount) })),
      reviews: reviews.rows,
      ads: ads.rows.map(a => ({ ...a, totalCost: Number(a.totalCost) }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/soko/sync-snapshot', async (req, res) => {
  if (!pool) return res.status(500).json({ error: 'DATABASE_URL haijawekwa.' });
  const client = await pool.connect();
  try {
    const { traders = [], products = [], orders = [], reviews = [], ads = [] } = req.body || {};
    await client.query('BEGIN');
    await client.query(`DELETE FROM ad_campaigns WHERE id IN ('ADV-501', 'ADV-502')`);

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
           updated_at = NOW()`,
        [t.id, t.businessName, t.traderType, t.fullName, t.phone, t.whatsapp, t.email || 'augustinboniphace@gmail.com', t.region, t.district, t.address, t.description || '', Boolean(t.verified), t.passwordHash || hashPasswordScrypt(crypto.randomBytes(10).toString('hex')), Boolean(t.isDemo)]
      );
    }

    for (const p of products) {
      await client.query(
        `INSERT INTO products (id, trader_id, name, category, price, unit, stock, min_order, published, artwork_seed, description)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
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
        [p.id, p.traderId, p.name, p.category, Number(p.price), p.unit, Number(p.stock), Number(p.minOrder), Boolean(p.published), Number(p.artworkSeed || 1), p.description]
      );
    }

    for (const o of orders) {
      await client.query(
        `INSERT INTO orders (id, trader_id, product_id, product_name, unit_price, quantity, total_amount, customer_name, customer_phone, region, district, address, payment_method, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, updated_at = NOW()`,
        [o.id, o.traderId, o.productId, o.productName, Number(o.unitPrice), Number(o.quantity), Number(o.totalAmount), o.customerName, o.customerPhone, o.region, o.district, o.address, o.paymentMethod, o.status]
      );
    }

    for (const r of reviews) {
      await client.query(
        `INSERT INTO reviews (id, product_id, author, rating, comment) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
        [r.id, r.productId, r.author, Number(r.rating), r.comment]
      );
    }

    for (const ad of ads) {
      if (ad.id === 'ADV-501' || ad.id === 'ADV-502') continue;
      const calcCost = (Number(ad.imageCount || 0) * 500) + (Number(ad.videoCount || 0) * Number(ad.videoMinutes || 0) * 1000);
      const ref = String(ad.paymentReference || makeClickPesaRef('AD')).replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 20);
      await client.query(
        `INSERT INTO ad_campaigns (id, trader_id, business_name, title, tagline, category, product_id, image_count, video_count, video_minutes, total_cost, payment_reference, payment_status, campaign_status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (id) DO UPDATE SET
           title = EXCLUDED.title,
           tagline = EXCLUDED.tagline,
           category = EXCLUDED.category,
           image_count = EXCLUDED.image_count,
           video_count = EXCLUDED.video_count,
           video_minutes = EXCLUDED.video_minutes,
           total_cost = EXCLUDED.total_cost`,
        [ad.id, ad.traderId, ad.businessName, ad.title, ad.tagline, ad.category, ad.productId || null, Number(ad.imageCount || 0), Number(ad.videoCount || 0), Number(ad.videoMinutes || 0), calcCost, ref, ad.paymentStatus || 'INASUBIRI_MALIPO', ad.status || 'HAIJAWASHWA']
      );
    }

    await client.query('COMMIT');
    res.json({ ok: true, syncedAt: new Date().toISOString() });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.post('/api/ads/initiate-payment', async (req, res) => {
  if (!pool) return res.status(500).json({ error: 'Hifadhidata haijaunganishwa.' });
  try {
    const authedTraderId = verifySessionToken(req);
    const {
      campaignId, traderId, businessName, title, tagline, category, productId,
      imageCount = 0, videoCount = 0, videoMinutes = 0, payerPhone
    } = req.body || {};

    const effectiveTraderId = authedTraderId || traderId;
    if (!effectiveTraderId) {
      return res.status(401).json({ error: 'Ingia kwenye akaunti ya mfanyabiashara kwanza.' });
    }

    const normalizedPhone = normalizeTzMsisdn(payerPhone);
    if (!normalizedPhone) return res.status(400).json({ error: 'Weka namba sahihi ya simu ya malipo.' });

    const imgs = Math.max(0, Math.floor(Number(imageCount || 0)));
    const vids = Math.max(0, Math.floor(Number(videoCount || 0)));
    const mins = Math.max(0, Math.floor(Number(videoMinutes || 0)));
    const totalCost = (imgs * 500) + (vids * mins * 1000);
    if (totalCost <= 0) return res.status(400).json({ error: 'Gharama ya tangazo lazima izidi TZS 0.' });

    const id = campaignId || `ADV-${Date.now()}`;
    const orderReference = makeClickPesaRef('SK');

    await pool.query(
      `INSERT INTO ad_campaigns (
         id, trader_id, business_name, title, tagline, category, product_id,
         image_count, video_count, video_minutes, total_cost,
         payment_reference, payment_provider, payment_status, campaign_status
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'CLICKPESA','INASUBIRI_MALIPO','HAIJAWASHWA')
       ON CONFLICT (id) DO UPDATE SET
         total_cost = EXCLUDED.total_cost,
         payment_reference = EXCLUDED.payment_reference,
         payment_provider = 'CLICKPESA',
         payment_status = 'INASUBIRI_MALIPO',
         campaign_status = 'HAIJAWASHWA'`,
      [id, effectiveTraderId, businessName || 'Mfanyabiashara wa SOKO', title, tagline, category, productId || null, imgs, vids, mins, totalCost, orderReference]
    );

    if (CLICKPESA_CLIENT_ID && CLICKPESA_API_KEY) {
      const token = await getClickPesaBearerToken();
      const cpRes = await fetch(CLICKPESA_USSD_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          amount: String(totalCost),
          currency: 'TZS',
          orderReference,
          phoneNumber: normalizedPhone
        })
      });
      const cpData = await cpRes.json().catch(() => ({}));
      if (!cpRes.ok) {
        return res.status(502).json({ error: cpData.message || 'ClickPesa imekataa ombi la USSD Push.', orderReference });
      }
    }

    res.status(201).json({
      ok: true,
      campaignId: id,
      orderReference,
      totalCost,
      phone: normalizedPhone,
      paymentStatus: 'INASUBIRI_MALIPO',
      campaignStatus: 'HAIJAWASHWA'
    });
  } catch (err) {
    console.error('ClickPesa initiate error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/ads/payment-status/:ref', async (req, res) => {
  if (!pool) return res.status(500).json({ error: 'Hifadhidata haijaunganishwa.' });
  try {
    const val = req.params.ref;
    const result = await pool.query(
      `SELECT id, payment_reference AS "orderReference", payment_status AS "paymentStatus",
              campaign_status AS "campaignStatus", expires_at AS "expiresAt"
       FROM ad_campaigns WHERE id = $1 OR payment_reference = $1 LIMIT 1`,
      [val]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Kampeni haikupatikana.' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/webhooks/mobile-money', async (req, res) => {
  if (!pool) return res.status(500).json({ error: 'Hifadhidata haijaunganishwa.' });
  if (!PAYMENT_WEBHOOK_SECRET) return res.status(500).json({ error: 'PAYMENT_WEBHOOK_SECRET haijawekwa.' });

  const signature = String(req.headers['x-webhook-signature'] || '');
  const expectedSig = crypto.createHmac('sha256', PAYMENT_WEBHOOK_SECRET).update(JSON.stringify(req.body || {})).digest('hex');
  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (!signature || sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return res.status(403).json({ error: 'Saini ya Webhook imekataliwa.' });
  }

  const body = req.body || {};
  const ref = body.orderReference || body.reference || body.paymentReference;
  const status = String(body.status || body.paymentStatus || '').toUpperCase();

  if (status === 'SUCCESS' || status === 'PAID' || status === 'COMPLETED' || status === 'SETTLED') {
    await pool.query(
      `UPDATE ad_campaigns SET payment_status = 'IMELIPWA', campaign_status = 'Linatumika', expires_at = NOW() + INTERVAL '30 days'
       WHERE payment_reference = $1 OR id = $1`,
      [ref]
    );
  } else if (status === 'FAILED' || status === 'CANCELLED' || status === 'EXPIRED') {
    await pool.query(
      `UPDATE ad_campaigns SET payment_status = 'IMESHINDIKANA', campaign_status = 'HAIJAWASHWA'
       WHERE payment_reference = $1 OR id = $1`,
      [ref]
    );
  }
  res.json({ received: true, ref, status });
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`Seva ya SOKO (${PUBLIC_SERVER_URL}) inafanya kazi kwenye bandari ${PORT}`);
});
