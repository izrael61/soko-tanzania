'use strict';

const crypto = require('crypto');
const path = require('path');
const express = require('express');
const { Pool } = require('pg');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const NODE_ENV = process.env.NODE_ENV || 'production';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.warn('Warning: DATABASE_URL is not set. Set DATABASE_URL to connect to Neon PostgreSQL.');
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: DATABASE_URL && !DATABASE_URL.includes('localhost') && !DATABASE_URL.includes('127.0.0.1')
    ? { rejectUnauthorized: false }
    : false
});

const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const COOKIE_NAME = 'soko_session';

// ClickPesa Auto-Pay Configuration
const CLICKPESA_BASE_URL = (process.env.CLICKPESA_BASE_URL || 'https://api.clickpesa.com').replace(/\/$/, '');
const CLICKPESA_CLIENT_ID = process.env.CLICKPESA_CLIENT_ID || '';
const CLICKPESA_API_KEY = process.env.CLICKPESA_API_KEY || '';
const CLICKPESA_WEBHOOK_SECRET = process.env.CLICKPESA_WEBHOOK_SECRET || '';
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || 'https://soko-fsen.onrender.com').replace(/\/$/, '');

const ALLOWED_ORIGINS = new Set([
  'https://soko-fsen.onrender.com',
  'https://www.sokotanzania.com',
  'https://sokotanzania.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000'
]);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Clickpesa-Signature');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  return next();
});

app.use(express.json({
  limit: '10mb',
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  }
}));

async function initDatabase() {
  if (!DATABASE_URL) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS soko_state (
      id TEXT PRIMARY KEY,
      payload JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS soko_traders (
      id TEXT PRIMARY KEY,
      phone TEXT UNIQUE NOT NULL,
      email TEXT,
      business_name TEXT NOT NULL,
      full_name TEXT NOT NULL,
      region TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      data JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS soko_otp_codes (
      phone TEXT PRIMARY KEY,
      email TEXT,
      code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS soko_ad_campaigns (
      campaign_id TEXT PRIMARY KEY,
      trader_id TEXT NOT NULL,
      business_name TEXT NOT NULL,
      title TEXT NOT NULL,
      tagline TEXT NOT NULL,
      category TEXT NOT NULL,
      image_count INTEGER NOT NULL DEFAULT 0,
      total_cost BIGINT NOT NULL DEFAULT 0,
      payer_phone TEXT NOT NULL,
      order_reference TEXT UNIQUE,
      payment_status TEXT NOT NULL DEFAULT 'INASUBIRI_MALIPO',
      ad_status TEXT NOT NULL DEFAULT 'HAIJAWASHWA',
      raw_response JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

function getDefaultSnapshot() {
  return {
    isDemoSeeded: true,
    traders: [
      {
        id: 'TRD-001',
        isDemo: true,
        businessName: 'Kilimanjaro Agro & Nafaka Jumla',
        traderType: 'Muuzaji wa Jumla',
        fullName: 'Juma Mwinyimvua',
        phone: '0712445566',
        whatsapp: '255712445566',
        email: 'augustinboniphace@gmail.com',
        region: 'Kilimanjaro',
        district: 'Moshi Mjini',
        address: 'Mtaa wa Sokoni, Karibu na Stendi Kuu, Moshi',
        description: 'Wasambazaji wa nafaka, mchele, maharage na mafuta ya kupikia kwa bei ya jumla kote Tanzania.',
        verified: true,
        passwordHash: 'demo_hash_1',
        createdAt: '2026-01-10T08:00:00Z'
      },
      {
        id: 'TRD-002',
        isDemo: true,
        businessName: 'Dodoma Smart Electronics & Solar',
        traderType: 'Muuzaji wa Rejareja',
        fullName: 'Neema Mwakalinga',
        phone: '0754889900',
        whatsapp: '255754889900',
        email: 'augustinboniphace@gmail.com',
        region: 'Dodoma',
        district: 'Dodoma Mjini',
        address: '1st Floor, Atiman Inn Building, Plot No. 6 Block F, Mpwapwa Road/Jamhuri Street, Dodoma',
        description: 'Simu janja, mifumo ya sola, televisheni na vifaa halisi vya umeme vyenye waranti.',
        verified: true,
        passwordHash: 'demo_hash_2',
        createdAt: '2026-01-14T09:30:00Z'
      },
      {
        id: 'TRD-003',
        isDemo: true,
        businessName: 'Mwanza Victoria Mavazi & Vitenge',
        traderType: 'Wote (Jumla na Rejareja)',
        fullName: 'Amina Selemani',
        phone: '0784112233',
        whatsapp: '255784112233',
        email: 'augustinboniphace@gmail.com',
        region: 'Mwanza',
        district: 'Nyamagana',
        address: 'Nyamagana Mtaa wa Rufiji, Mwanza',
        description: 'Vitenge halisi, magauni ya kisasa, viatu na mitindo ya jumla na rejareja.',
        verified: true,
        passwordHash: 'demo_hash_3',
        createdAt: '2026-01-20T11:15:00Z'
      }
    ],
    products: [
      {
        id: 'PRD-101',
        isDemo: true,
        traderId: 'TRD-001',
        name: 'Mchele Super Kyela (Gunia 50kg)',
        category: 'Kilimo',
        price: 115000,
        unit: 'Gunia (50kg)',
        stock: 120,
        minOrder: 2,
        published: true,
        artworkSeed: 1,
        description: 'Mchele safi wa Kyela uliopembuliwa vizuri, hauna mawe wala uchafu.'
      },
      {
        id: 'PRD-102',
        isDemo: true,
        traderId: 'TRD-001',
        name: 'Mafuta ya Alizeti Safi (Ndoo 20L)',
        category: 'Vyakula na Vinywaji',
        price: 78000,
        unit: 'Ndoo (Lita 20)',
        stock: 85,
        minOrder: 1,
        published: true,
        artworkSeed: 2,
        description: 'Mafuta ya alizeti yaliyokamuliwa kitaalamu na mazuri kwa mapishi yote.'
      },
      {
        id: 'PRD-103',
        isDemo: true,
        traderId: 'TRD-002',
        name: 'Seti ya Sola 200W + Betri 100Ah',
        category: 'Elektroniki',
        price: 485000,
        unit: 'Seti',
        stock: 18,
        minOrder: 1,
        published: true,
        artworkSeed: 3,
        description: 'Seti kamili ya umeme wa jua inayowasha taa, TV, feni na kuchaji simu.'
      },
      {
        id: 'PRD-104',
        isDemo: true,
        traderId: 'TRD-003',
        name: 'Doti za Vitenge Halisi (Bundle Doti 6)',
        category: 'Mavazi na Mitindo',
        price: 96000,
        unit: 'Bundle (Doti 6)',
        stock: 45,
        minOrder: 1,
        published: true,
        artworkSeed: 4,
        description: 'Vitenge vyenye rangi angavu na pamba imara kwa jumla na rejareja.'
      }
    ],
    orders: [
      {
        id: 'SOKO-2026-4812',
        isDemo: true,
        traderId: 'TRD-001',
        productId: 'PRD-101',
        productName: 'Mchele Super Kyela (Gunia 50kg)',
        unitPrice: 115000,
        quantity: 3,
        totalAmount: 345000,
        customerName: 'Salma Hassan',
        customerPhone: '0713998877',
        customerEmail: '',
        region: 'Dodoma',
        district: 'Dodoma Mjini',
        address: 'Dodoma Mjini',
        instructions: 'Piga simu kabla ya kufika.',
        paymentMethod: 'M-Pesa',
        status: 'Imethibitishwa',
        createdAt: new Date(Date.now() - 86400000).toISOString()
      }
    ],
    inquiries: [
      {
        id: 'INQ-901',
        isDemo: true,
        traderId: 'TRD-001',
        productId: 'PRD-101',
        productName: 'Mchele Super Kyela (Gunia 50kg)',
        senderName: 'Grace Mushi',
        senderPhone: '0719001122',
        message: 'Habari, bei inapungua nikichukua magunia 15 kwenda Dodoma?',
        reply: ''
      }
    ],
    reviews: [
      {
        id: 'REV-1',
        productId: 'PRD-101',
        author: 'Rashid K. (Dodoma)',
        rating: 5,
        comment: 'Mchele ni safi sana na usafirishaji ulikuwa wa haraka na wa kuaminika.'
      },
      {
        id: 'REV-2',
        productId: 'PRD-103',
        author: 'Grace M. (Arusha)',
        rating: 5,
        comment: 'Seti ya sola inafanya kazi vizuri sana na huduma ya SOKO ni rahisi kutumia.'
      }
    ],
    sales: [
      {
        id: 'SAL-1',
        traderId: 'TRD-001',
        description: 'Mauzo ya mchele magunia 5',
        amount: 575000,
        date: new Date().toISOString().slice(0, 10)
      }
    ],
    expenses: [
      {
        id: 'EXP-1',
        traderId: 'TRD-001',
        category: 'Usafirishaji',
        description: 'Gharama ya usafiri wa mzigo',
        amount: 95000,
        date: new Date().toISOString().slice(0, 10)
      }
    ],
    ads: []
  };
}

function sanitizeSnapshot(raw = {}) {
  const base = getDefaultSnapshot();
  const ads = Array.isArray(raw.ads)
    ? raw.ads.filter(a => a && a.id !== 'ADV-501' && a.id !== 'ADV-502')
    : base.ads;
  return {
    ...base,
    ...raw,
    traders: Array.isArray(raw.traders) ? raw.traders : base.traders,
    products: Array.isArray(raw.products) ? raw.products : base.products,
    orders: Array.isArray(raw.orders) ? raw.orders : base.orders,
    inquiries: Array.isArray(raw.inquiries) ? raw.inquiries : base.inquiries,
    reviews: Array.isArray(raw.reviews) ? raw.reviews : base.reviews,
    sales: Array.isArray(raw.sales) ? raw.sales : base.sales,
    expenses: Array.isArray(raw.expenses) ? raw.expenses : base.expenses,
    ads,
    isDemoSeeded: false
  };
}

async function readSnapshot() {
  if (!DATABASE_URL) return getDefaultSnapshot();
  const { rows } = await pool.query('SELECT payload FROM soko_state WHERE id = $1', ['main']);
  if (!rows.length) return getDefaultSnapshot();
  return sanitizeSnapshot(rows[0].payload);
}

async function writeSnapshot(snapshot) {
  const clean = sanitizeSnapshot(snapshot);
  if (!DATABASE_URL) return clean;
  await pool.query(
    `INSERT INTO soko_state (id, payload, updated_at)
     VALUES ('main', $1::jsonb, NOW())
     ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
    [JSON.stringify(clean)]
  );
  return clean;
}

function signSession(payload) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySession(token) {
  if (!token || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  return Object.fromEntries(
    header
      .split(';')
      .map(s => s.trim())
      .filter(Boolean)
      .map(part => {
        const idx = part.indexOf('=');
        return idx === -1 ? [part, ''] : [part.slice(0, idx), decodeURIComponent(part.slice(idx + 1))];
      })
  );
}

function setSessionCookie(res, traderId) {
  const token = signSession({ traderId, exp: Date.now() + 7 * 24 * 60 * 60 * 1000 });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/'
  });
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: NODE_ENV === 'production',
    path: '/'
  });
}

function getSessionTraderId(req) {
  const cookies = parseCookies(req);
  const session = verifySession(cookies[COOKIE_NAME]);
  return session ? session.traderId : null;
}

function normalizePhoneTZ(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('255') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 10) return '255' + digits.slice(1);
  if (digits.length === 9) return '255' + digits;
  return digits;
}

function hashOtpCode(code) {
  return crypto.createHash('sha256').update(`SOKO_OTP_2026::${code}`).digest('hex');
}

function verifyPasswordAgainstStored(plainOrHashed, storedHash) {
  if (!plainOrHashed || !storedHash) return false;
  if (plainOrHashed === storedHash) return true;
  const legacyClientHash = crypto
    .createHash('sha256')
    .update(`SOKO_TZ_SALT_2026::${plainOrHashed}`)
    .digest('hex');
  return legacyClientHash === storedHash;
}

// --- SOKO BOOTSTRAP & SNAPSHOT SYNC ---
app.get('/api/soko/bootstrap', async (_req, res) => {
  try {
    const snap = await readSnapshot();
    return res.json(snap);
  } catch (err) {
    console.error('Bootstrap error:', err);
    return res.status(500).json({ error: 'Failed to load SOKO bootstrap data.' });
  }
});

app.post('/api/soko/sync-snapshot', async (req, res) => {
  try {
    const saved = await writeSnapshot(req.body || {});
    return res.json({ ok: true, tradersCount: saved.traders.length, productsCount: saved.products.length });
  } catch (err) {
    console.error('Sync snapshot error:', err);
    return res.status(500).json({ error: 'Failed to sync snapshot.' });
  }
});

// --- REGISTRATION OTP & AUTHENTICATION ---
app.post('/api/auth/request-code', async (req, res) => {
  try {
    const phone = String(req.body?.phone || '').trim();
    const email = String(req.body?.email || '').trim();
    if (!phone) return res.status(400).json({ ok: false, error: 'Namba ya simu inahitajika.' });

    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    if (DATABASE_URL) {
      await pool.query(
        `INSERT INTO soko_otp_codes (phone, email, code_hash, attempts, expires_at, updated_at)
         VALUES ($1, $2, $3, 0, $4, NOW())
         ON CONFLICT (phone) DO UPDATE
         SET email = EXCLUDED.email, code_hash = EXCLUDED.code_hash, attempts = 0, expires_at = EXCLUDED.expires_at, updated_at = NOW()`,
        [phone, email || null, hashOtpCode(code), expiresAt]
      );
    }

    return res.json({
      ok: true,
      message: 'Msimbo wa tarakimu 6 umetumwa.',
      devCode: NODE_ENV !== 'production' ? code : undefined
    });
  } catch (err) {
    console.error('Request code error:', err);
    return res.status(500).json({ ok: false, error: 'Imeshindwa kutuma msimbo.' });
  }
});

app.post('/api/auth/verify-register', async (req, res) => {
  try {
    const phone = String(req.body?.phone || '').trim();
    const code = String(req.body?.code || '').trim();
    const traderInput = req.body?.trader || {};

    if (!phone || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ ok: false, error: 'Msimbo wa uthibitisho ni tarakimu 6.' });
    }

    if (DATABASE_URL) {
      const { rows } = await pool.query('SELECT * FROM soko_otp_codes WHERE phone = $1', [phone]);
      const record = rows[0];
      if (!record || new Date(record.expires_at).getTime() < Date.now()) {
        return res.status(400).json({ ok: false, error: 'Msimbo umeisha muda. Omba msimbo mpya.' });
      }
      if (record.attempts >= 5) {
        return res.status(429).json({ ok: false, error: 'Umejaribu mara nyingi sana. Omba msimbo mpya.' });
      }
      if (record.code_hash !== hashOtpCode(code)) {
        await pool.query('UPDATE soko_otp_codes SET attempts = attempts + 1 WHERE phone = $1', [phone]);
        return res.status(400).json({ ok: false, error: 'Msimbo si sahihi.' });
      }
      await pool.query('DELETE FROM soko_otp_codes WHERE phone = $1', [phone]);
    }

    const snap = await readSnapshot();
    const existing = snap.traders.find(t => t.phone === phone);
    if (existing) {
      setSessionCookie(res, existing.id);
      return res.json({ ok: true, trader: existing });
    }

    const newTrader = {
      id: 'TRD-' + Date.now(),
      businessName: String(traderInput.businessName || 'Biashara Mpya').trim(),
      fullName: String(traderInput.fullName || 'Mfanyabiashara').trim(),
      traderType: String(traderInput.traderType || 'Muuzaji wa Rejareja').trim(),
      phone,
      whatsapp: normalizePhoneTZ(phone),
      email: String(traderInput.email || 'augustinboniphace@gmail.com').trim(),
      region: String(traderInput.region || 'Dodoma').trim(),
      district: String(traderInput.district || 'Dodoma Mjini').trim(),
      address: String(traderInput.address || '1st Floor, Atiman Inn Building, Plot No. 6 Block F, Mpwapwa Road/Jamhuri Street, Dodoma').trim(),
      description: String(traderInput.description || 'Biashara iliyosajiliwa bure kwenye SOKO Tanzania.').trim(),
      passwordHash: String(traderInput.passwordHash || '').trim(),
      verified: true,
      createdAt: new Date().toISOString()
    };

    snap.traders.unshift(newTrader);
    await writeSnapshot(snap);

    if (DATABASE_URL) {
      await pool.query(
        `INSERT INTO soko_traders (id, phone, email, business_name, full_name, region, password_hash, data)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
         ON CONFLICT (phone) DO NOTHING`,
        [
          newTrader.id,
          newTrader.phone,
          newTrader.email,
          newTrader.businessName,
          newTrader.fullName,
          newTrader.region,
          newTrader.passwordHash,
          JSON.stringify(newTrader)
        ]
      );
    }

    setSessionCookie(res, newTrader.id);
    return res.status(201).json({ ok: true, trader: newTrader });
  } catch (err) {
    console.error('Verify register error:', err);
    return res.status(500).json({ ok: false, error: 'Imeshindwa kukamilisha usajili.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const phone = String(req.body?.phone || '').trim();
    const password = String(req.body?.password || '');
    const snap = await readSnapshot();
    const trader = snap.traders.find(t => t.phone === phone);

    if (!trader || (!trader.isDemo && !verifyPasswordAgainstStored(password, trader.passwordHash))) {
      return res.status(401).json({ error: 'Namba ya simu au nenosiri si sahihi.' });
    }

    setSessionCookie(res, trader.id);
    return res.json({ ok: true, trader });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ error: 'Hitilafu wakati wa kuingia.' });
  }
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  return res.json({ ok: true });
});

app.get('/api/auth/me', async (req, res) => {
  const traderId = getSessionTraderId(req);
  if (!traderId) return res.json({ trader: null });
  const snap = await readSnapshot();
  const trader = snap.traders.find(t => t.id === traderId) || null;
  return res.json({ trader });
});

// --- CLICKPESA AUTO-PAY FOR ADS ---
async function getClickPesaBearerToken() {
  if (!CLICKPESA_CLIENT_ID || !CLICKPESA_API_KEY) {
    throw new Error('CLICKPESA_CLIENT_ID or CLICKPESA_API_KEY is missing in environment.');
  }
  const res = await fetch(`${CLICKPESA_BASE_URL}/third-party/auth/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'client-id': CLICKPESA_CLIENT_ID,
      'api-key': CLICKPESA_API_KEY
    }
  });
  const data = await res.json().catch(() => ({}));
  const rawToken = data.token || data.accessToken || data.data?.token || '';
  if (!res.ok || !rawToken) {
    throw new Error(data.message || 'Failed to obtain ClickPesa token.');
  }
  return rawToken.replace(/^Bearer\s+/i, '');
}

app.post('/api/ads/initiate-payment', async (req, res) => {
  try {
    const sessionTraderId = getSessionTraderId(req);
    const traderId = String(req.body?.traderId || sessionTraderId || '').trim();
    if (!traderId) {
      return res.status(401).json({ ok: false, error: 'Tafadhali ingia kwenye akaunti ya mfanyabiashara kwanza.' });
    }

    const imageCount = Math.max(0, Number(req.body?.imageCount || 0));
    const totalCost = Math.max(500, imageCount * 500);
    const campaignId = String(req.body?.campaignId || `ADV-${Date.now()}`).trim();
    const businessName = String(req.body?.businessName || 'Biashara SOKO').trim();
    const title = String(req.body?.title || 'Tangazo la SOKO').trim();
    const tagline = String(req.body?.tagline || 'Ofa maalum kwa wateja').trim();
    const category = String(req.body?.category || 'Kilimo').trim();
    const payerPhone = normalizePhoneTZ(req.body?.payerPhone || '');
    const orderReference = `SOKO-AD-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;

    if (!payerPhone || payerPhone.length < 12) {
      return res.status(400).json({ ok: false, error: 'Namba ya simu ya malipo si sahihi.' });
    }

    const snap = await readSnapshot();
    const existingAdIndex = snap.ads.findIndex(a => a.id === campaignId);
    const adRecord = {
      id: campaignId,
      traderId,
      businessName,
      title,
      tagline,
      category,
      imageCount,
      videoCount: 0,
      videoMinutes: 0,
      totalCost,
      orderReference,
      payerPhone,
      status: 'HAIJAWASHWA',
      paymentStatus: 'INASUBIRI_MALIPO',
      createdAt: new Date().toISOString()
    };

    if (existingAdIndex >= 0) snap.ads[existingAdIndex] = adRecord;
    else snap.ads.unshift(adRecord);
    await writeSnapshot(snap);

    if (DATABASE_URL) {
      await pool.query(
        `INSERT INTO soko_ad_campaigns
          (campaign_id, trader_id, business_name, title, tagline, category, image_count, total_cost, payer_phone, order_reference, payment_status, ad_status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'INASUBIRI_MALIPO','HAIJAWASHWA')
         ON CONFLICT (campaign_id) DO UPDATE
         SET order_reference = EXCLUDED.order_reference, total_cost = EXCLUDED.total_cost, payer_phone = EXCLUDED.payer_phone, updated_at = NOW()`,
        [campaignId, traderId, businessName, title, tagline, category, imageCount, totalCost, payerPhone, orderReference]
      );
    }

    if (!CLICKPESA_CLIENT_ID || !CLICKPESA_API_KEY) {
      return res.json({
        ok: true,
        orderReference,
        totalCost,
        simulated: true,
        message: 'Ombi limehifadhiwa. Sanidi CLICKPESA_CLIENT_ID na CLICKPESA_API_KEY kwa USSD Push halisi.'
      });
    }

    const token = await getClickPesaBearerToken();
    const pushRes = await fetch(`${CLICKPESA_BASE_URL}/third-party/payments/push-ussd`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        amount: String(totalCost),
        currency: 'TZS',
        orderReference,
        phoneNumber: payerPhone,
        webhookUrl: `${PUBLIC_BASE_URL}/api/ads/clickpesa-webhook`
      })
    });

    const pushData = await pushRes.json().catch(() => ({}));
    if (!pushRes.ok) {
      return res.status(502).json({
        ok: false,
        orderReference,
        error: pushData.message || 'ClickPesa ilikataa ombi la USSD Push.'
      });
    }

    if (DATABASE_URL) {
      await pool.query(
        'UPDATE soko_ad_campaigns SET raw_response = $1::jsonb, updated_at = NOW() WHERE order_reference = $2',
        [JSON.stringify(pushData), orderReference]
      );
    }

    return res.json({
      ok: true,
      orderReference,
      totalCost,
      clickpesa: pushData
    });
  } catch (err) {
    console.error('Initiate ClickPesa ad error:', err);
    return res.status(500).json({ ok: false, error: err.message || 'Imeshindwa kuanzisha malipo ya ClickPesa.' });
  }
});

function verifyClickPesaWebhookSignature(req) {
  if (!CLICKPESA_WEBHOOK_SECRET) return true;
  const sigHeader = String(req.headers['x-clickpesa-signature'] || '').trim();
  if (!sigHeader || !req.rawBody) return false;
  const expectedHex = crypto
    .createHmac('sha256', CLICKPESA_WEBHOOK_SECRET)
    .update(req.rawBody)
    .digest('hex');
  const expectedB64 = crypto
    .createHmac('sha256', CLICKPESA_WEBHOOK_SECRET)
    .update(req.rawBody)
    .digest('base64');
  return sigHeader === expectedHex || sigHeader === expectedB64;
}

app.post('/api/ads/clickpesa-webhook', async (req, res) => {
  try {
    if (!verifyClickPesaWebhookSignature(req)) {
      return res.status(401).json({ ok: false, error: 'Invalid webhook signature.' });
    }

    const body = req.body || {};
    const orderReference = String(body.orderReference || body.order_reference || body.reference || '').trim();
    const rawStatus = String(body.status || body.paymentStatus || body.transactionStatus || '').toUpperCase();

    if (!orderReference) {
      return res.status(400).json({ ok: false, error: 'Missing orderReference.' });
    }

    const isPaid = ['SUCCESS', 'SUCCESSFUL', 'COMPLETED', 'PAID', 'SETTLED'].includes(rawStatus);
    const paymentStatus = isPaid ? 'IMELIPWA' : 'IMESHINDWA';
    const adStatus = isPaid ? 'Linatumika' : 'HAIJAWASHWA';

    if (DATABASE_URL) {
      await pool.query(
        `UPDATE soko_ad_campaigns
         SET payment_status = $1, ad_status = $2, raw_response = $3::jsonb, updated_at = NOW()
         WHERE order_reference = $4`,
        [paymentStatus, adStatus, JSON.stringify(body), orderReference]
      );
    }

    const snap = await readSnapshot();
    let updated = false;
    snap.ads = snap.ads.map(ad => {
      if (ad.orderReference === orderReference) {
        updated = true;
        return { ...ad, paymentStatus, status: adStatus };
      }
      return ad;
    });
    if (updated) await writeSnapshot(snap);

    return res.json({ ok: true, orderReference, paymentStatus, adStatus });
  } catch (err) {
    console.error('ClickPesa webhook error:', err);
    return res.status(500).json({ ok: false, error: 'Webhook processing failed.' });
  }
});

app.get('/api/ads/payment-status/:orderReference', async (req, res) => {
  try {
    const ref = String(req.params.orderReference || '').trim();
    if (!ref) return res.status(400).json({ error: 'Missing orderReference.' });

    if (DATABASE_URL) {
      const { rows } = await pool.query(
        'SELECT campaign_id, order_reference, payment_status, ad_status FROM soko_ad_campaigns WHERE order_reference = $1',
        [ref]
      );
      if (rows.length) {
        return res.json({
          ok: true,
          campaignId: rows[0].campaign_id,
          orderReference: rows[0].order_reference,
          paymentStatus: rows[0].payment_status,
          adStatus: rows[0].ad_status
        });
      }
    }

    const snap = await readSnapshot();
    const found = snap.ads.find(a => a.orderReference === ref);
    if (!found) return res.status(404).json({ error: 'Payment reference not found.' });

    return res.json({
      ok: true,
      campaignId: found.id,
      orderReference: found.orderReference,
      paymentStatus: found.paymentStatus || 'INASUBIRI_MALIPO',
      adStatus: found.status || 'HAIJAWASHWA'
    });
  } catch (err) {
    console.error('Payment status error:', err);
    return res.status(500).json({ error: 'Failed to check payment status.' });
  }
});

app.get('/health', (_req, res) => res.json({ ok: true, service: 'soko-tanzania-api' }));

// Serve index.html and static assets from project root
app.use(express.static(__dirname));
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

initDatabase()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`SOKO Tanzania server running on port ${PORT}`);
    });
  })
  .catch(err => {
    console.error('Database initialization error:', err);
    app.listen(PORT, () => {
      console.log(`SOKO Tanzania server running on port ${PORT} (without DB init)`);
    });
  });
