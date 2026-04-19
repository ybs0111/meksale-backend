// EC-22: 카카오페이 승인 실패 시 재고 복구 + 주문 canceled.
//
// 실행 전제:
//   - DATABASE_URL, JWT_SECRET 환경변수 설정
//   - 001_init + 002_geo_payments + 003_pickup_scheduled 마이그레이션 적용
//   - seed.sql 로 기본 customer/owner/store/bundle 적재
//   - KAKAOPAY_ADMIN_KEY 미설정 (stub 경로 활성)
//
// 실행:  node backend/tests/payments.approve-fail.test.js
//
// 본 테스트는 Jest/Mocha 등 외부 러너 없이 `node --test` 호환 형태로 작성.
// 러너 도입은 다음 이터에서 결정.

const test = require('node:test');
const assert = require('node:assert/strict');

// server 로드 전에 환경변수 안전장치 (테스트 환경에 누락 시 즉시 실패 메시지).
for (const k of ['DATABASE_URL', 'JWT_SECRET']) {
  if (!process.env[k]) {
    console.error(`[tests] missing env ${k}`);
    process.exit(1);
  }
}

const jwt = require('jsonwebtoken');
const db = require('../src/db');
const kakao = require('../src/payments/kakao');

// 간단한 supertest 대체: http 모듈로 express app 에 직접 주입.
// server.js 는 listen 까지 수행하므로 app 재사용을 위해 라우터를 직접 구성한다.
const express = require('express');
const authRoutes = require('../src/routes/auth');
const storesRoutes = require('../src/routes/stores');
const bundlesRoutes = require('../src/routes/bundles');
const ordersRoutes = require('../src/routes/orders');
const paymentsRoutes = require('../src/routes/payments');

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/auth', authRoutes);
  app.use('/stores', storesRoutes);
  app.use('/bundles', bundlesRoutes);
  app.use('/orders', ordersRoutes);
  app.use('/payments', paymentsRoutes);
  return app;
}

function request(app, method, path, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const { port } = server.address();
      const payload = body ? JSON.stringify(body) : null;
      const req = http.request(
        {
          host: '127.0.0.1', port, method, path,
          headers: {
            'Content-Type': 'application/json',
            ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        },
        (res) => {
          let buf = '';
          res.on('data', (c) => { buf += c; });
          res.on('end', () => {
            server.close();
            let parsed = null;
            try { parsed = buf ? JSON.parse(buf) : null; } catch (_) { parsed = buf; }
            resolve({ status: res.statusCode, body: parsed });
          });
        }
      );
      req.on('error', (e) => { server.close(); reject(e); });
      if (payload) req.write(payload);
      req.end();
    });
  });
}

test('EC-22: kakao.approve 실패 시 payment=failed + 재고 복구 + order=canceled', async (t) => {
  const app = buildApp();

  // 1) 테스트용 사용자/점포/번들 seed (격리된 행으로 시작).
  const user = await db.query(
    `INSERT INTO users (email, password_hash, name, phone, role)
     VALUES ($1, 'x', 'tester', '010', 'customer') RETURNING id`,
    [`ec22_${Date.now()}@t.local`]
  );
  const userId = user.rows[0].id;
  const token = jwt.sign({ sub: userId, role: 'customer', email: 't' }, process.env.JWT_SECRET);

  const owner = await db.query(
    `INSERT INTO users (email, password_hash, name, phone, role)
     VALUES ($1, 'x', 'o', '010', 'owner') RETURNING id`,
    [`ec22_owner_${Date.now()}@t.local`]
  );
  const store = await db.query(
    `INSERT INTO stores (owner_id, name, brand, city, district, dong, address)
     VALUES ($1,'t','GS25','서울특별시','강남구','역삼동','addr') RETURNING id`,
    [owner.rows[0].id]
  );
  // 30분 절대 그리드 위 슬롯: 다음 정각.
  const now = Date.now();
  const slot = new Date(Math.ceil(now / (30 * 60 * 1000)) * (30 * 60 * 1000) + 30 * 60 * 1000);
  const endAt = new Date(slot.getTime() + 2 * 60 * 60 * 1000);
  const bundle = await db.query(
    `INSERT INTO bundles (store_id, title, price, quantity_total, quantity_remaining,
                          pickup_start_at, pickup_end_at)
     VALUES ($1,'box',3000,5,5,$2,$3) RETURNING id, quantity_remaining`,
    [store.rows[0].id, slot.toISOString(), endAt.toISOString()]
  );
  const bundleId = bundle.rows[0].id;
  const remainingBefore = bundle.rows[0].quantity_remaining;

  t.after(async () => {
    kakao.__resetTestHook();
    await db.query(`DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE user_id=$1)`, [userId]);
    await db.query(`DELETE FROM orders WHERE user_id=$1`, [userId]);
    await db.query(`DELETE FROM bundles WHERE id=$1`, [bundleId]);
    await db.query(`DELETE FROM stores WHERE id=$1`, [store.rows[0].id]);
    await db.query(`DELETE FROM users WHERE id IN ($1,$2)`, [userId, owner.rows[0].id]);
  });

  // 2) 주문 생성 → pending + ready + 재고 1 차감.
  const orderRes = await request(app, 'POST', '/orders', {
    token,
    body: {
      bundle_id: bundleId,
      quantity: 1,
      payment_provider: 'kakaopay',
      pickup_scheduled_at: slot.toISOString(),
    },
  });
  assert.equal(orderRes.status, 201);
  assert.equal(orderRes.body.order.status, 'pending');
  assert.equal(orderRes.body.payment.status, 'ready');
  const orderId = orderRes.body.order.id;

  const afterOrder = await db.query(`SELECT quantity_remaining FROM bundles WHERE id=$1`, [bundleId]);
  assert.equal(afterOrder.rows[0].quantity_remaining, remainingBefore - 1);

  // 3) approve 훅으로 실패 주입.
  kakao.__setTestHook({
    approve: async () => {
      const err = new Error('kakao_approve_failed');
      err.status = 400;
      err.body = { error_code: -780, msg: 'simulated failure' };
      throw err;
    },
  });

  const approveRes = await request(app, 'POST', '/payments/kakao/approve', {
    token,
    body: { order_id: orderId, pg_token: 'fake' },
  });
  assert.equal(approveRes.status, 502);
  assert.equal(approveRes.body.error, 'payment_approve_failed');

  // 4) 상태/재고 검증.
  const o = await db.query(`SELECT status FROM orders WHERE id=$1`, [orderId]);
  assert.equal(o.rows[0].status, 'canceled');

  const p = await db.query(`SELECT status FROM payments WHERE order_id=$1`, [orderId]);
  assert.equal(p.rows[0].status, 'failed');

  const restored = await db.query(`SELECT quantity_remaining FROM bundles WHERE id=$1`, [bundleId]);
  assert.equal(restored.rows[0].quantity_remaining, remainingBefore);
});
