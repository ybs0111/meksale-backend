const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const db = require('../db');

const router = express.Router();

function signToken(user) {
  return jwt.sign(
    { sub: user.id, role: user.role, email: user.email },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

// POST /auth/register
router.post('/register', async (req, res) => {
  const { email, password, name, phone, role } = req.body || {};
  if (!email || !password || !name || !phone || !role) {
    return res.status(400).json({ error: 'missing_fields' });
  }
  // admin 은 자가 가입이 아니라 기존 admin 이 승격해야 하므로 공개 엔드포인트에선 허용 안 함.
  if (!['customer', 'owner'].includes(role)) {
    return res.status(400).json({ error: 'invalid_role' });
  }
  try {
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await db.query(
      `INSERT INTO users (email, password_hash, name, phone, role)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, email, name, phone, role, created_at`,
      [email, hash, name, phone, role]
    );
    const user = rows[0];
    return res.status(201).json({ user, token: signToken(user) });
  } catch (err) {
    console.error('register error:', err);
    if (err.code === '23505') return res.status(409).json({ error: 'email_taken' });
    return res.status(500).json({ error: 'server_error' });
  }
});

// POST /auth/login
router.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'missing_fields' });
  const { rows } = await db.query(
    `SELECT id, email, password_hash, name, phone, role FROM users WHERE email = $1`,
    [email]
  );
  const user = rows[0];
  if (!user) return res.status(401).json({ error: 'invalid_credentials' });
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) return res.status(401).json({ error: 'invalid_credentials' });
  delete user.password_hash;
  return res.json({ user, token: signToken(user) });
});

module.exports = router;
