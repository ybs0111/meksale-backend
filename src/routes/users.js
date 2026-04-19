const express = require('express');
const { authenticate } = require('../middleware/auth');
const ordersRoutes = require('./orders');

const router = express.Router();

// GET /users/:userId/orders — RESTful canonical path.
// 동작은 routes/orders.js 의 listUserOrders 와 동일하다 (중복 구현 방지).
router.get('/:userId/orders', authenticate, ordersRoutes.listUserOrders);

module.exports = router;
