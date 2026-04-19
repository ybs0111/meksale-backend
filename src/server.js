require('dotenv').config();
const express = require('express');
const path = require('path');

// 필수 환경변수 검증 — 누락 시 즉시 종료해 런타임 500을 사전에 차단한다.
const REQUIRED_ENV = ['DATABASE_URL', 'JWT_SECRET'];
const missingEnv = REQUIRED_ENV.filter((k) => !process.env[k]);
if (missingEnv.length) {
  console.error(`[fatal] missing required env: ${missingEnv.join(', ')}`);
  process.exit(1);
}

const db = require('./db');
const authRoutes = require('./routes/auth');
const storesRoutes = require('./routes/stores');
const bundlesRoutes = require('./routes/bundles');
const ordersRoutes = require('./routes/orders');
const paymentsRoutes = require('./routes/payments');
const usersRoutes = require('./routes/users');
const adminRoutes = require('./routes/admin');
const notificationsRoutes = require('./routes/notifications');
const uploadsRoutes = require('./routes/uploads');

const app = express();
app.use(express.json());

// 업로드된 이미지 정적 파일 서빙
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

app.get('/health', (_req, res) => res.json({ ok: true }));

app.use('/auth', authRoutes);
app.use('/stores', storesRoutes);
app.use('/bundles', bundlesRoutes);
app.use('/orders', ordersRoutes);
app.use('/payments', paymentsRoutes);
app.use('/users', usersRoutes);
app.use('/admin', adminRoutes);
app.use('/notifications', notificationsRoutes);
app.use('/uploads', uploadsRoutes);

// 전역 에러 핸들러 — PG 타임아웃(55P03/57014)을 503으로 매핑해 공통 처리.
app.use((err, _req, res, _next) => {
  console.error(err);
  const mapped = db.mapPgError && db.mapPgError(err);
  if (mapped) return res.status(mapped.status).json({ error: mapped.error });
  res.status(500).json({ error: 'server_error' });
});

const port = process.env.PORT || 4000;
app.listen(port, () => console.log(`backend listening on :${port}`));
