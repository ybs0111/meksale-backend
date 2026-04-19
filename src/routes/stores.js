const express = require('express');
const db = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');

const router = express.Router();

// 업종 7종 (004 마이그레이션). 앱 범위 확대로 편의점 외 업종 지원.
const STORE_TYPES = new Set([
  'convenience_store',
  'restaurant',
  'bakery',
  'grocery',
  'chinese',
  'cafe',
  'other',
]);

// GET /stores
//   Query params:
//     city, district, dong       — 시/구/동 3단계 필터 (부분 적용 가능)
//     store_type                 — 업종 필터 (7종 중 하나)
//     lat, lng, radius_km        — GPS 반경 검색 (셋 다 동시 필요)
router.get('/', async (req, res) => {
  const { city, district, dong, store_type, lat, lng, radius_km } = req.query;

  const conds = [];
  const params = [];
  if (city) { params.push(city); conds.push(`city = $${params.length}`); }
  if (district) { params.push(district); conds.push(`district = $${params.length}`); }
  if (dong) { params.push(dong); conds.push(`dong = $${params.length}`); }
  if (store_type) {
    if (!STORE_TYPES.has(store_type)) return res.status(400).json({ error: 'invalid_store_type' });
    params.push(store_type); conds.push(`store_type = $${params.length}`);
  }

  let geomExpr = null;
  let distanceSelect = '';
  let orderBy = 'ORDER BY created_at DESC';

  if (lat !== undefined || lng !== undefined || radius_km !== undefined) {
    const latNum = parseFloat(lat);
    const lngNum = parseFloat(lng);
    if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) {
      return res.status(400).json({ error: 'invalid_lat_lng' });
    }
    if (latNum < -90 || latNum > 90 || lngNum < -180 || lngNum > 180) {
      return res.status(400).json({ error: 'invalid_lat_lng_range' });
    }
    params.push(lngNum); const lngIdx = params.length;
    params.push(latNum); const latIdx = params.length;
    geomExpr = `ST_SetSRID(ST_MakePoint($${lngIdx}, $${latIdx}), 4326)::geography`;
    distanceSelect = `, ST_Distance(geom, ${geomExpr}) / 1000.0 AS distance_km`;
    orderBy = `ORDER BY geom <-> ${geomExpr} NULLS LAST`;

    if (radius_km !== undefined) {
      const r = parseFloat(radius_km);
      if (!Number.isFinite(r) || r <= 0 || r > 100) {
        return res.status(400).json({ error: 'invalid_radius_km' });
      }
      params.push(r * 1000);
      conds.push(`geom IS NOT NULL AND ST_DWithin(geom, ${geomExpr}, $${params.length})`);
    }
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const { rows } = await db.query(
    `SELECT id, owner_id, name, brand, store_type, city, district, dong, address,
            latitude, longitude, phone, image_url, created_at${distanceSelect}
     FROM stores ${where}
     ${orderBy}
     LIMIT 200`,
    params
  );
  return res.json({ stores: rows });
});

// GET /stores/:id — 단건 조회 (RESTful)
router.get('/:id(\\d+)', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid_id' });
  const { rows } = await db.query(
    `SELECT id, owner_id, name, brand, store_type, city, district, dong, address,
            latitude, longitude, phone, image_url, created_at
     FROM stores WHERE id = $1`,
    [id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'store_not_found' });
  return res.json({ store: rows[0] });
});

// GET /stores/:id/bundles — 매장별 활성 묶음 (RESTful nested)
router.get('/:id(\\d+)/bundles', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid_id' });
  const { rows } = await db.query(
    `SELECT * FROM bundles
     WHERE store_id = $1 AND status = 'active' AND pickup_end_at > NOW()
     ORDER BY expires_today DESC, pickup_end_at ASC`,
    [id]
  );
  return res.json({ bundles: rows });
});

// 운영시간 형식 검증: "HH:MM" (24h). null 허용.
function parseTimeField(v) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) return undefined;
  return v;
}

// POST /stores (owner only) — district + store_type 필수, 운영시간/이미지는 선택.
router.post('/', authenticate, requireRole('owner'), async (req, res) => {
  const {
    name, brand, store_type, city, district, dong, address,
    latitude, longitude, phone, open_time, close_time, image_url,
  } = req.body || {};
  if (!name || !brand || !city || !district || !dong || !address) {
    return res.status(400).json({ error: 'missing_fields' });
  }
  const type = store_type || 'convenience_store';
  if (!STORE_TYPES.has(type)) return res.status(400).json({ error: 'invalid_store_type' });

  const lat = latitude == null || latitude === '' ? null : parseFloat(latitude);
  const lng = longitude == null || longitude === '' ? null : parseFloat(longitude);
  if (lat !== null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) {
    return res.status(400).json({ error: 'invalid_latitude' });
  }
  if (lng !== null && (!Number.isFinite(lng) || lng < -180 || lng > 180)) {
    return res.status(400).json({ error: 'invalid_longitude' });
  }
  const openT = parseTimeField(open_time);
  const closeT = parseTimeField(close_time);
  if (openT === undefined || closeT === undefined) {
    return res.status(400).json({ error: 'invalid_operating_hours' });
  }

  const { rows } = await db.query(
    `INSERT INTO stores (owner_id, name, brand, store_type, city, district, dong, address,
                         latitude, longitude, phone, open_time, close_time, image_url)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     RETURNING *`,
    [req.user.sub, name, brand, type, city, district, dong, address,
     lat, lng, phone || null, openT, closeT, image_url || null]
  );
  return res.status(201).json({ store: rows[0] });
});

// POST /stores/:id/reviews (customer) — 고객 1명당 점포 1리뷰.
router.post('/:id(\\d+)/reviews', authenticate, async (req, res) => {
  const storeId = parseInt(req.params.id, 10);
  if (!Number.isInteger(storeId) || storeId <= 0) return res.status(400).json({ error: 'invalid_id' });
  const { rating, comment } = req.body || {};
  const r = parseInt(rating, 10);
  if (!Number.isInteger(r) || r < 1 || r > 5) return res.status(400).json({ error: 'invalid_rating' });

  const store = await db.query(`SELECT id FROM stores WHERE id = $1`, [storeId]);
  if (!store.rows[0]) return res.status(404).json({ error: 'store_not_found' });

  try {
    const { rows } = await db.query(
      `INSERT INTO reviews (store_id, user_id, rating, comment)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [storeId, req.user.sub, r, comment || null]
    );
    return res.status(201).json({ review: rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'review_already_exists' });
    console.error('POST /stores/:id/reviews failed:', err);
    const mapped = db.mapPgError(err);
    if (mapped) return res.status(mapped.status).json({ error: mapped.error });
    return res.status(500).json({ error: 'server_error' });
  }
});

// GET /stores/:id/reviews — 최신순.
router.get('/:id(\\d+)/reviews', async (req, res) => {
  const storeId = parseInt(req.params.id, 10);
  if (!Number.isInteger(storeId) || storeId <= 0) return res.status(400).json({ error: 'invalid_id' });
  const { rows } = await db.query(
    `SELECT r.id, r.store_id, r.user_id, r.rating, r.comment, r.created_at,
            u.name AS user_name
     FROM reviews r
     JOIN users u ON u.id = r.user_id
     WHERE r.store_id = $1
     ORDER BY r.created_at DESC
     LIMIT 200`,
    [storeId]
  );
  return res.json({ reviews: rows });
});

module.exports = router;
