const express = require('express');
const db = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');

const router = express.Router();

// GET /bundles/:id — 단건 조회 (RESTful). 만료 여부와 무관하게 응답.
router.get('/:id(\\d+)', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid_id' });
  const { rows } = await db.query(`SELECT * FROM bundles WHERE id = $1`, [id]);
  if (!rows[0]) return res.status(404).json({ error: 'bundle_not_found' });
  return res.json({ bundle: rows[0] });
});

// GET /bundles/nearby?lat=&lng=&radius_km=&store_type=
router.get('/nearby', async (req, res) => {
  const { lat, lng, radius_km, store_type } = req.query;
  const latNum = parseFloat(lat);
  const lngNum = parseFloat(lng);
  if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) {
    return res.status(400).json({ error: 'invalid_lat_lng' });
  }
  const r = radius_km ? parseFloat(radius_km) : 3;
  const params = [lngNum, latNum, r * 1000];
  const typeFilter = store_type ? `AND s.store_type = $4` : '';
  if (store_type) params.push(store_type);

  const { rows } = await db.query(
    `SELECT b.*, s.name AS store_name, s.brand AS store_brand,
            s.address AS store_address, s.store_type,
            ST_Distance(s.geom, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography) / 1000.0 AS distance_km
     FROM bundles b
     JOIN stores s ON s.id = b.store_id
     WHERE b.status = 'active' AND b.pickup_end_at > NOW()
       AND s.geom IS NOT NULL
       AND ST_DWithin(s.geom, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, $3)
       ${typeFilter}
     ORDER BY b.expires_today DESC, b.pickup_end_at ASC
     LIMIT 100`,
    params
  );
  return res.json({ bundles: rows });
});

// GET /bundles?store_id=
router.get('/', async (req, res) => {
  const { store_id } = req.query;
  if (store_id === undefined || store_id === '') {
    return res.status(400).json({ error: 'store_id_required' });
  }
  const storeId = parseInt(store_id, 10);
  if (!Number.isInteger(storeId) || storeId <= 0 || String(storeId) !== String(store_id)) {
    return res.status(400).json({ error: 'invalid_store_id' });
  }
  // 런타임 만료 필터: status='active' 여도 pickup_end_at 이 지난 번들은 주문 불가 품목으로 간주.
  // 자동 마감 배치는 다음 이터에서 도입 예정이며, 그전까지 응답/주문 노출을 차단한다.
  const { rows } = await db.query(
    `SELECT * FROM bundles
     WHERE store_id = $1 AND status = 'active' AND pickup_end_at > NOW()
     ORDER BY expires_today DESC, pickup_end_at ASC`,
    [storeId]
  );
  return res.json({ bundles: rows });
});

// POST /bundles (owner only, must own store)
router.post('/', authenticate, requireRole('owner'), async (req, res) => {
  const {
    store_id, title, description, price, original_price,
    quantity_total, pickup_start_at, pickup_end_at, expires_today, image_url,
  } = req.body || {};

  // 필수값: 0/false 허용을 고려해 null/undefined 로만 판정한다.
  const required = { store_id, title, price, quantity_total, pickup_start_at, pickup_end_at };
  for (const [k, v] of Object.entries(required)) {
    if (v === undefined || v === null || v === '') {
      return res.status(400).json({ error: 'missing_fields', field: k });
    }
  }

  const storeId = parseInt(store_id, 10);
  const priceNum = parseInt(price, 10);
  const origPriceNum = original_price == null ? null : parseInt(original_price, 10);
  const qtyTotal = parseInt(quantity_total, 10);

  if (!Number.isInteger(storeId) || storeId <= 0) return res.status(400).json({ error: 'invalid_store_id' });
  if (!Number.isInteger(priceNum) || priceNum <= 0) return res.status(400).json({ error: 'invalid_price' });
  if (origPriceNum !== null && (!Number.isInteger(origPriceNum) || origPriceNum < 0)) {
    return res.status(400).json({ error: 'invalid_original_price' });
  }
  if (!Number.isInteger(qtyTotal) || qtyTotal <= 0) return res.status(400).json({ error: 'invalid_quantity_total' });

  const startAt = new Date(pickup_start_at);
  const endAt = new Date(pickup_end_at);
  if (isNaN(startAt.getTime()) || isNaN(endAt.getTime())) {
    return res.status(400).json({ error: 'invalid_pickup_time' });
  }
  if (endAt <= startAt) return res.status(400).json({ error: 'pickup_end_before_start' });
  if (endAt.getTime() <= Date.now()) return res.status(400).json({ error: 'pickup_end_in_past' });

  const own = await db.query(`SELECT owner_id FROM stores WHERE id = $1`, [storeId]);
  if (!own.rows[0]) return res.status(404).json({ error: 'store_not_found' });
  if (own.rows[0].owner_id !== req.user.sub) return res.status(403).json({ error: 'not_store_owner' });

  const { rows } = await db.query(
    `INSERT INTO bundles
     (store_id, title, description, price, original_price, quantity_total, quantity_remaining,
      pickup_start_at, pickup_end_at, expires_today, image_url)
     VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,COALESCE($9,false),$10)
     RETURNING *`,
    [storeId, title, description || null, priceNum, origPriceNum,
     qtyTotal, startAt.toISOString(), endAt.toISOString(), expires_today, image_url || null]
  );
  return res.status(201).json({ bundle: rows[0] });
});

module.exports = router;
