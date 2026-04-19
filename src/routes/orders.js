const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const kakao = require('../payments/kakao');

const router = express.Router();

function genPickupCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// POST /orders — 묶음 구매 (트랜잭션 + FOR UPDATE)
// 재고는 즉시 선점 차감하되, 주문 상태는 'pending' 으로 생성된다.
// 이후 결제 승인 콜백에서 'paid' 로 전환되며, 실패/취소 시 재고를 복구한다.
router.post('/', authenticate, async (req, res) => {
  const body = req.body || {};
  const { bundle_id, quantity } = body;
  // 결제 수단: snake_case(payment_provider) 정식, frontend 호환을 위해 camelCase(paymentProvider) 도 수용.
  const provider = body.payment_provider || body.paymentProvider || 'kakaopay';
  // 픽업 슬롯: 정식 snake_case(pickup_scheduled_at), 호환 camelCase(pickupScheduledAt) 도 수용.
  const pickupScheduledRaw = body.pickup_scheduled_at || body.pickupScheduledAt;

  const bundleId = parseInt(bundle_id, 10);
  const qty = parseInt(quantity, 10);
  if (!bundleId || !qty || qty <= 0) return res.status(400).json({ error: 'invalid_input' });
  if (!['kakaopay', 'tosspay'].includes(provider)) {
    return res.status(400).json({ error: 'invalid_payment_provider' });
  }

  // 픽업 슬롯 1차 검증 (형식/과거). 범위/슬롯 정렬 검증은 bundle 잠금 후 수행.
  if (!pickupScheduledRaw) return res.status(400).json({ error: 'invalid_pickup_time' });
  const pickupScheduledAt = new Date(pickupScheduledRaw);
  if (isNaN(pickupScheduledAt.getTime())) {
    return res.status(400).json({ error: 'invalid_pickup_time' });
  }
  if (pickupScheduledAt.getTime() <= Date.now()) {
    return res.status(400).json({ error: 'pickup_in_past' });
  }

  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const b = await client.query(
      `SELECT id, store_id, title, price, quantity_remaining, status,
              pickup_start_at, pickup_end_at
       FROM bundles WHERE id = $1 FOR UPDATE`,
      [bundleId]
    );
    const bundle = b.rows[0];
    if (!bundle) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'bundle_not_found' }); }

    // 가드 순서 (EC-04-10 회귀 고정): status → 만료 → 슬롯 → 재고.
    if (bundle.status !== 'active') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'bundle_unavailable' }); }
    if (new Date(bundle.pickup_end_at).getTime() <= Date.now()) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'bundle_expired' });
    }
    // 픽업 슬롯 검증: bundle 픽업 윈도우 안 + 절대 정각/30분 그리드 (UTC epoch 기준).
    // 절대 그리드: UTC epoch 를 30분으로 나눈 나머지가 0 이어야 함 → minute∈{0,30}, sec/ms=0.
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
    if (bundle.quantity_remaining < qty) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'insufficient_stock' }); }

    const totalPrice = bundle.price * qty;
    const pickupCode = genPickupCode();

    // BUG-011 수정: 'paid' 하드코딩 제거. 기본값(pending)으로 생성.
    const o = await client.query(
      `INSERT INTO orders (user_id, bundle_id, store_id, quantity, total_price, pickup_code, status, pickup_scheduled_at)
       VALUES ($1,$2,$3,$4,$5,$6,'pending',$7)
       RETURNING *`,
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

    // 결제 ready — 카카오페이 (tosspay는 다음 단계). 실패 시 트랜잭션 롤백으로 재고도 원복된다.
    let payment;
    if (provider === 'kakaopay') {
      const ready = await kakao.ready({
        orderId: order.id,
        userId: req.user.sub,
        itemName: bundle.title,
        quantity: qty,
        totalAmount: totalPrice,
      });
      const pay = await client.query(
        `INSERT INTO payments (order_id, provider, provider_tid, amount, status, ready_payload)
         VALUES ($1,'kakaopay',$2,$3,'ready',$4)
         RETURNING *`,
        [order.id, ready.tid, totalPrice, ready.raw]
      );
      payment = { ...pay.rows[0], redirect_url: ready.redirectUrl };
    } else {
      // tosspay: 다음 단계
      await client.query('ROLLBACK');
      return res.status(501).json({ error: 'provider_not_implemented' });
    }

    await client.query('COMMIT');
    return res.status(201).json({ order, payment });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* noop */ }
    console.error('POST /orders failed:', err);
    if (res.headersSent) return;
    const mapped = db.mapPgError(err);
    if (mapped) return res.status(mapped.status).json({ error: mapped.error });
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

// POST /orders/:orderId/cancel — 주문 취소 (재고 복구 + 결제 취소)
// - status='pending' 또는 'paid' (픽업 전) 만 취소 가능.
// - 재고 복구는 FOR UPDATE 로 bundle 행을 다시 잠가 안전하게 수행.
router.post('/:orderId/cancel', authenticate, async (req, res) => {
  const orderId = parseInt(req.params.orderId, 10);
  if (!orderId) return res.status(400).json({ error: 'invalid_order_id' });

  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const o = await client.query(
      `SELECT * FROM orders WHERE id = $1 FOR UPDATE`,
      [orderId]
    );
    const order = o.rows[0];
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'order_not_found' }); }
    if (order.user_id !== req.user.sub) { await client.query('ROLLBACK'); return res.status(403).json({ error: 'forbidden' }); }
    if (!['pending', 'paid'].includes(order.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'order_not_cancelable' });
    }
    if (order.picked_up_at) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'already_picked_up' }); }

    // 재고 복구
    await client.query(
      `SELECT id FROM bundles WHERE id = $1 FOR UPDATE`,
      [order.bundle_id]
    );
    await client.query(
      `UPDATE bundles
       SET quantity_remaining = quantity_remaining + $1,
           status = CASE WHEN status = 'soldout' THEN 'active' ELSE status END,
           updated_at = NOW()
       WHERE id = $2`,
      [order.quantity, order.bundle_id]
    );

    // 결제 취소 (이미 approved 상태일 때만 PG 취소 호출)
    const p = await client.query(
      `SELECT * FROM payments WHERE order_id = $1 FOR UPDATE`,
      [orderId]
    );
    const payment = p.rows[0];
    if (payment && payment.status === 'approved' && payment.provider === 'kakaopay') {
      await kakao.cancel({ tid: payment.provider_tid, amount: payment.amount });
    }
    if (payment) {
      await client.query(
        `UPDATE payments SET status = 'canceled', updated_at = NOW() WHERE id = $1`,
        [payment.id]
      );
    }

    const upd = await client.query(
      `UPDATE orders SET status = 'canceled', updated_at = NOW() WHERE id = $1 RETURNING *`,
      [orderId]
    );
    await client.query('COMMIT');
    return res.json({ order: upd.rows[0] });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* noop */ }
    console.error('POST /orders/:id/cancel failed:', err);
    if (res.headersSent) return;
    const mapped = db.mapPgError(err);
    if (mapped) return res.status(mapped.status).json({ error: mapped.error });
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

// GET /orders/:userId  (기존 경로, deprecated)
// GET /users/:userId/orders 와 동일 동작.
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
