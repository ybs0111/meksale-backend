const express = require('express');
const db = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');

const router = express.Router();

// 모든 /admin 경로는 role='admin' 요구.
router.use(authenticate, requireRole('admin'));

// GET /admin/stores/pending — 승인 대기 점포 목록.
router.get('/stores/pending', async (_req, res) => {
  const { rows } = await db.query(
    `SELECT id, owner_id, name, brand, store_type, city, district, dong, address,
            latitude, longitude, phone, created_at
     FROM stores
     WHERE approval_status = 'pending_approval'
     ORDER BY created_at ASC
     LIMIT 200`
  );
  return res.json({ stores: rows });
});

// POST /admin/stores/approve — 점포 승인/거부.
// body: { store_id, action: 'approve'|'reject', rejection_reason? }
router.post('/stores/approve', async (req, res) => {
  const { store_id, action, rejection_reason } = req.body || {};
  const storeId = parseInt(store_id, 10);
  if (!Number.isInteger(storeId) || storeId <= 0) return res.status(400).json({ error: 'invalid_store_id' });
  if (!['approve', 'reject'].includes(action)) return res.status(400).json({ error: 'invalid_action' });

  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const s = await client.query(`SELECT * FROM stores WHERE id = $1 FOR UPDATE`, [storeId]);
    const store = s.rows[0];
    if (!store) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'store_not_found' }); }
    if (store.approval_status !== 'pending_approval') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'store_not_pending' });
    }

    if (action === 'approve') {
      const { rows } = await client.query(
        `UPDATE stores
            SET approval_status = 'approved',
                approved_at = NOW(),
                approved_by = $1,
                rejection_reason = NULL,
                updated_at = NOW()
          WHERE id = $2
          RETURNING *`,
        [req.user.sub, storeId]
      );
      await client.query('COMMIT');
      return res.json({ store: rows[0] });
    } else {
      if (!rejection_reason || typeof rejection_reason !== 'string') {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'rejection_reason_required' });
      }
      const { rows } = await client.query(
        `UPDATE stores
            SET approval_status = 'rejected',
                approved_by = $1,
                rejection_reason = $2,
                updated_at = NOW()
          WHERE id = $3
          RETURNING *`,
        [req.user.sub, rejection_reason, storeId]
      );
      await client.query('COMMIT');
      return res.json({ store: rows[0] });
    }
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('POST /admin/stores/approve failed:', err);
    if (res.headersSent) return;
    const mapped = db.mapPgError(err);
    if (mapped) return res.status(mapped.status).json({ error: mapped.error });
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

module.exports = router;
