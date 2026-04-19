const express = require('express');
const { authenticate } = require('../middleware/auth');
const db = require('../db');
const ordersRoutes = require('./orders');

const router = express.Router();

// GET /users/:userId/orders — RESTful canonical path.
router.get('/:userId/orders', authenticate, ordersRoutes.listUserOrders);

// GET /users/:userId/owned-stores — 내가 owner_id인 가게 목록
router.get('/:userId/owned-stores', authenticate, async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ error: 'invalid_user_id' });
  if (req.user.sub !== userId) return res.status(403).json({ error: 'forbidden' });
  const { rows } = await db.query(
    `SELECT id, owner_id, name, brand, store_type, city, district, dong, address,
            latitude, longitude, phone, image_url, open_time, close_time, created_at
     FROM stores WHERE owner_id = $1 ORDER BY created_at DESC`,
    [userId]
  );
  return res.json({ stores: rows });
});

module.exports = router;
