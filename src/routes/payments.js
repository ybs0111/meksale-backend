const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const kakao = require('../payments/kakao');

const router = express.Router();

// POST /payments/kakao/ready — (선택) /orders 에서 이미 ready 를 호출하지만,
// 프론트에서 별도 ready 재시도가 필요한 경우를 위해 제공.
router.post('/kakao/ready', authenticate, async (req, res) => {
  const { order_id } = req.body || {};
  const orderId = parseInt(order_id, 10);
  if (!orderId) return res.status(400).json({ error: 'invalid_order_id' });

  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const o = await client.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
    const order = o.rows[0];
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'order_not_found' }); }
    if (order.user_id !== req.user.sub) { await client.query('ROLLBACK'); return res.status(403).json({ error: 'forbidden' }); }
    if (order.status !== 'pending') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'order_not_pending' }); }

    const b = await client.query(`SELECT title FROM bundles WHERE id = $1`, [order.bundle_id]);
    const ready = await kakao.ready({
      orderId: order.id,
      userId: order.user_id,
      itemName: b.rows[0]?.title || 'bundle',
      quantity: order.quantity,
      totalAmount: order.total_price,
    });
    const pay = await client.query(
      `INSERT INTO payments (order_id, provider, provider_tid, amount, status, ready_payload)
       VALUES ($1,'kakaopay',$2,$3,'ready',$4)
       RETURNING *`,
      [order.id, ready.tid, order.total_price, ready.raw]
    );
    await client.query('COMMIT');
    return res.status(201).json({ payment: { ...pay.rows[0], redirect_url: ready.redirectUrl } });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('POST /payments/kakao/ready failed:', err);
    if (res.headersSent) return;
    const mapped = db.mapPgError(err);
    if (mapped) return res.status(mapped.status).json({ error: mapped.error });
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

// POST /payments/kakao/approve — 카카오에서 redirect 로 돌아올 때 프론트가 호출.
// body: { order_id, pg_token }
router.post('/kakao/approve', authenticate, async (req, res) => {
  const { order_id, pg_token } = req.body || {};
  const orderId = parseInt(order_id, 10);
  if (!orderId || !pg_token) return res.status(400).json({ error: 'invalid_input' });

  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const o = await client.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
    const order = o.rows[0];
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'order_not_found' }); }
    if (order.user_id !== req.user.sub) { await client.query('ROLLBACK'); return res.status(403).json({ error: 'forbidden' }); }
    if (order.status !== 'pending') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'order_not_pending' }); }

    const p = await client.query(
      `SELECT * FROM payments
       WHERE order_id = $1 AND provider = 'kakaopay' AND status = 'ready'
       ORDER BY id DESC LIMIT 1
       FOR UPDATE`,
      [orderId]
    );
    const payment = p.rows[0];
    if (!payment) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'payment_not_ready' }); }

    let approved;
    try {
      approved = await kakao.approve({
        tid: payment.provider_tid,
        orderId: order.id,
        userId: order.user_id,
        pgToken: pg_token,
        totalAmount: payment.amount,
      });
    } catch (e) {
      // PG 승인 실패 → 결제/주문 실패 처리 + 재고 복구
      await client.query(
        `UPDATE payments SET status = 'failed', approve_payload = $1, updated_at = NOW() WHERE id = $2`,
        [e.body || { message: e.message }, payment.id]
      );
      await client.query(`SELECT id FROM bundles WHERE id = $1 FOR UPDATE`, [order.bundle_id]);
      await client.query(
        `UPDATE bundles
         SET quantity_remaining = quantity_remaining + $1,
             status = CASE WHEN status = 'soldout' THEN 'active' ELSE status END,
             updated_at = NOW()
         WHERE id = $2`,
        [order.quantity, order.bundle_id]
      );
      await client.query(
        `UPDATE orders SET status = 'canceled', updated_at = NOW() WHERE id = $1`,
        [order.id]
      );
      await client.query('COMMIT');
      return res.status(502).json({ error: 'payment_approve_failed' });
    }

    await client.query(
      `UPDATE payments
       SET status = 'approved', approve_payload = $1, approved_at = NOW(), updated_at = NOW()
       WHERE id = $2`,
      [approved, payment.id]
    );
    const upd = await client.query(
      `UPDATE orders SET status = 'paid', updated_at = NOW() WHERE id = $1 RETURNING *`,
      [order.id]
    );

    await client.query('COMMIT');
    return res.json({ order: upd.rows[0], payment: { ...payment, status: 'approved' } });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('POST /payments/kakao/approve failed:', err);
    if (res.headersSent) return;
    const mapped = db.mapPgError(err);
    if (mapped) return res.status(mapped.status).json({ error: mapped.error });
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

module.exports = router;
