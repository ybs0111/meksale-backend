const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

function genPickupCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// POST /orders — 예약 (결제 없음, 현장결제 방식)
// 재고 즉시 선점, status='reserved' 로 생성
router.post('/', authenticate, async (req, res) => {
  const body = req.body || {};
  const { bundle_id, quantity } = body;
  const pickupScheduledRaw = body.pickup_scheduled_at || body.pickupScheduledAt;

  const bundleId = parseInt(bundle_id, 10);
  const qty = parseInt(quantity, 10);
  if (!bundleId || !qty || qty <= 0) return res.status(400).json({ error: 'invalid_input' });

  if (!pickupScheduledRaw) return res.status(400).json({ error: 'invalid_pickup_time' });
  const pickupScheduledAt = new Date(pickupScheduledRaw);
  if (isNaN(pickupScheduledAt.getTime())) return res.status(400).json({ error: 'invalid_pickup_time' });
  if (pickupScheduledAt.getTime() <= Date.now()) return res.status(400).json({ error: 'pickup_in_past' });

  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const b = await client.query(
      `SELECT id, store_id, title, price, quantity_remaining, status, pickup_start_at, pickup_end_at
       FROM bundles WHERE id = $1 FOR UPDATE`,
      [bundleId]
    );
    const bundle = b.rows[0];
    if (!bundle) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'bundle_not_found' }); }
    if (bundle.status !== 'active') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'bundle_unavailable' }); }
    if (new Date(bundle.pickup_end_at).getTime() <= Date.now()) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'bundle_expired' });
    }
    const startMs = new Date(bundle.pickup_start_at).getTime();
    const endMs = new Date(bundle.pickup_end_at).getTime();
    const pickMs = pickupScheduledAt.getTime();
    if (pickMs < startMs || pickMs > endMs) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'pickup_out_of_range' });
    }
    const SLOT_MS = 30 * 60 * 1000;
    if (pickMs % SLOT_MS !== 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'invalid_pickup_slot' });
    }
    if (bundle.quantity_remaining < qty) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'insufficient_stock' });
    }

    const totalPrice = bundle.price * qty;
    const pickupCode = genPickupCode();

    const o = await client.query(
      `INSERT INTO orders (user_id, bundle_id, store_id, quantity, total_price, pickup_code, status, pickup_scheduled_at)
       VALUES ($1,$2,$3,$4,$5,$6,'reserved',$7) RETURNING *`,
      [req.user.sub, bundle.id, bundle.store_id, qty, totalPrice, pickupCode, pickupScheduledAt.toISOString()]
    );
    const order = o.rows[0];

    const newRemaining = bundle.quantity_remaining - qty;
    await client.query(
      `UPDATE bundles
       SET quantity_remaining = $1,
           status = CASE WHEN $1 = 0 THEN 'soldout' ELSE status END,
           updated_at = NOW()
       WHERE id = $2`,
      [newRemaining, bundle.id]
    );

    await client.query('COMMIT');
    return res.status(201).json({ order });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('POST /orders failed:', err);
    if (res.headersSent) return;
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

// POST /orders/:id/confirm — 점주가 예약 확인
router.post('/:orderId/confirm', authenticate, async (req, res) => {
  const orderId = parseInt(req.params.orderId, 10);
  if (!orderId) return res.status(400).json({ error: 'invalid_order_id' });
  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const o = await client.query(`SELECT o.*, s.owner_id FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.id = $1 FOR UPDATE`, [orderId]);
    const order = o.rows[0];
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'order_not_found' }); }
    if (order.owner_id !== req.user.sub) { await client.query('ROLLBACK'); return res.status(403).json({ error: 'forbidden' }); }
    if (order.status !== 'reserved') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'order_not_reservable' }); }
    const upd = await client.query(
      `UPDATE orders SET status = 'confirmed', updated_at = NOW() WHERE id = $1 RETURNING *`,
      [orderId]
    );
    await client.query('COMMIT');
    return res.json({ order: upd.rows[0] });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    return res.status(500).json({ error: 'server_error' });
  } finally { client.release(); }
});

// POST /orders/:id/complete — 점주가 현장결제 완료 확인
router.post('/:orderId/complete', authenticate, async (req, res) => {
  const orderId = parseInt(req.params.orderId, 10);
  if (!orderId) return res.status(400).json({ error: 'invalid_order_id' });
  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const o = await client.query(`SELECT o.*, s.owner_id FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.id = $1 FOR UPDATE`, [orderId]);
    const order = o.rows[0];
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'order_not_found' }); }
    if (order.owner_id !== req.user.sub) { await client.query('ROLLBACK'); return res.status(403).json({ error: 'forbidden' }); }
    if (!['reserved', 'confirmed'].includes(order.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'order_not_completable' });
    }
    const upd = await client.query(
      `UPDATE orders SET status = 'completed', picked_up_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *`,
      [orderId]
    );
    await client.query('COMMIT');
    return res.json({ order: upd.rows[0] });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    return res.status(500).json({ error: 'server_error' });
  } finally { client.release(); }
});

// POST /orders/:id/no-show — 점주가 노쇼 처리 (재고 복구 + 고객 신뢰점수 하락)
router.post('/:orderId/no-show', authenticate, async (req, res) => {
  const orderId = parseInt(req.params.orderId, 10);
  if (!orderId) return res.status(400).json({ error: 'invalid_order_id' });
  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const o = await client.query(`SELECT o.*, s.owner_id FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.id = $1 FOR UPDATE`, [orderId]);
    const order = o.rows[0];
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'order_not_found' }); }
    if (order.owner_id !== req.user.sub) { await client.query('ROLLBACK'); return res.status(403).json({ error: 'forbidden' }); }
    if (!['reserved', 'confirmed'].includes(order.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'order_not_active' });
    }
    // 재고 복구
    await client.query(
      `UPDATE bundles SET quantity_remaining = quantity_remaining + $1,
         status = CASE WHEN status = 'soldout' THEN 'active' ELSE status END,
         updated_at = NOW() WHERE id = $2`,
      [order.quantity, order.bundle_id]
    );
    // 고객 신뢰점수 -10
    await client.query(
      `UPDATE users SET trust_score = GREATEST(0, COALESCE(trust_score, 100) - 10) WHERE id = $1`,
      [order.user_id]
    );
    const upd = await client.query(
      `UPDATE orders SET status = 'no_show', updated_at = NOW() WHERE id = $1 RETURNING *`,
      [orderId]
    );
    await client.query('COMMIT');
    return res.json({ order: upd.rows[0] });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    return res.status(500).json({ error: 'server_error' });
  } finally { client.release(); }
});

// POST /orders/:id/dispute — 고객이 점포 불만 신고 (완료 후 3일 이내)
router.post('/:orderId/dispute', authenticate, async (req, res) => {
  const orderId = parseInt(req.params.orderId, 10);
  if (!orderId) return res.status(400).json({ error: 'invalid_order_id' });
  const { reason } = req.body || {};
  if (!reason || typeof reason !== 'string' || reason.trim().length < 10) {
    return res.status(400).json({ error: 'reason_too_short' });
  }
  const o = await db.query(`SELECT * FROM orders WHERE id = $1`, [orderId]);
  const order = o.rows[0];
  if (!order) return res.status(404).json({ error: 'order_not_found' });
  if (order.user_id !== req.user.sub) return res.status(403).json({ error: 'forbidden' });
  if (order.status !== 'completed') return res.status(409).json({ error: 'only_completed_orders' });
  const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  if (new Date(order.picked_up_at) < threeDaysAgo) {
    return res.status(409).json({ error: 'dispute_period_expired' });
  }
  try {
    const { rows } = await db.query(
      `INSERT INTO disputes (order_id, store_id, user_id, reason) VALUES ($1,$2,$3,$4) RETURNING *`,
      [orderId, order.store_id, req.user.sub, reason.trim()]
    );
    // 점포 신뢰점수 -5
    await db.query(
      `UPDATE stores SET trust_score = GREATEST(0, COALESCE(trust_score, 100) - 5) WHERE id = $1`,
      [order.store_id]
    );
    return res.status(201).json({ dispute: rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'dispute_already_filed' });
    return res.status(500).json({ error: 'server_error' });
  }
});

// POST /orders/:id/cancel — 취소 (reserved/confirmed 상태만, 재고 복구)
router.post('/:orderId/cancel', authenticate, async (req, res) => {
  const orderId = parseInt(req.params.orderId, 10);
  if (!orderId) return res.status(400).json({ error: 'invalid_order_id' });
  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const o = await client.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
    const order = o.rows[0];
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'order_not_found' }); }
    if (order.user_id !== req.user.sub) { await client.query('ROLLBACK'); return res.status(403).json({ error: 'forbidden' }); }
    if (!['reserved', 'confirmed', 'pending', 'paid'].includes(order.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'order_not_cancelable' });
    }
    await client.query(
      `UPDATE bundles SET quantity_remaining = quantity_remaining + $1,
         status = CASE WHEN status = 'soldout' THEN 'active' ELSE status END,
         updated_at = NOW() WHERE id = $2`,
      [order.quantity, order.bundle_id]
    );
    const upd = await client.query(
      `UPDATE orders SET status = 'canceled', updated_at = NOW() WHERE id = $1 RETURNING *`,
      [orderId]
    );
    await client.query('COMMIT');
    return res.json({ order: upd.rows[0] });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    return res.status(500).json({ error: 'server_error' });
  } finally { client.release(); }
});

// GET /stores/:storeId/orders — 점주가 자기 가게 주문 목록 조회
router.get('/store/:storeId', authenticate, async (req, res) => {
  const storeId = parseInt(req.params.storeId, 10);
  if (!storeId) return res.status(400).json({ error: 'invalid_store_id' });
  const store = await db.query(`SELECT owner_id FROM stores WHERE id = $1`, [storeId]);
  if (!store.rows[0]) return res.status(404).json({ error: 'store_not_found' });
  if (store.rows[0].owner_id !== req.user.sub) return res.status(403).json({ error: 'forbidden' });
  const { rows } = await db.query(
    `SELECT o.*, b.title AS bundle_title, u.name AS customer_name,
            COALESCE(u.trust_score, 100) AS customer_trust_score
     FROM orders o
     JOIN bundles b ON b.id = o.bundle_id
     JOIN users u ON u.id = o.user_id
     WHERE o.store_id = $1
     ORDER BY o.created_at DESC
     LIMIT 200`,
    [storeId]
  );
  return res.json({ orders: rows });
});

// GET /orders/:userId (기존 경로 호환)
async function listUserOrders(req, res) {
  const userId = parseInt(req.params.userId, 10);
  if (!userId) return res.status(400).json({ error: 'invalid_user_id' });
  if (req.user.sub !== userId) return res.status(403).json({ error: 'forbidden' });
  const { rows } = await db.query(
    `SELECT o.*, b.title AS bundle_title, s.name AS store_name
     FROM orders o
     JOIN bundles b ON b.id = o.bundle_id
     JOIN stores s ON s.id = o.store_id
     WHERE o.user_id = $1
     ORDER BY o.created_at DESC`,
    [userId]
  );
  return res.json({ orders: rows });
}

router.get('/:userId', authenticate, listUserOrders);
router.listUserOrders = listUserOrders;

module.exports = router;
