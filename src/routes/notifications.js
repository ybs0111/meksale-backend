const express = require('express');
const db = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');

const router = express.Router();

// POST /notifications/tokens — 본인 FCM 토큰 등록/업서트.
router.post('/tokens', authenticate, async (req, res) => {
  const { token, platform } = req.body || {};
  if (!token || typeof token !== 'string' || token.length > 500) {
    return res.status(400).json({ error: 'invalid_token' });
  }
  if (!['ios', 'android', 'web'].includes(platform)) {
    return res.status(400).json({ error: 'invalid_platform' });
  }
  const { rows } = await db.query(
    `INSERT INTO fcm_tokens (user_id, token, platform)
     VALUES ($1,$2,$3)
     ON CONFLICT (token) DO UPDATE
       SET user_id = EXCLUDED.user_id,
           platform = EXCLUDED.platform,
           updated_at = NOW()
     RETURNING *`,
    [req.user.sub, token, platform]
  );
  return res.status(201).json({ fcm_token: rows[0] });
});

// POST /notifications/push — admin/owner 가 알림 발송 요청 (스켈레톤).
// 실제 FCM 송신은 다음 이터. 현재는 대상 토큰을 조회해 "queued" 상태만 기록.
// body: { target: 'user'|'store_subscribers'|'all', target_id?, title, body }
router.post('/push', authenticate, requireRole('admin'), async (req, res) => {
  const { target, target_id, title, body } = req.body || {};
  if (!['user', 'store_subscribers', 'all'].includes(target)) {
    return res.status(400).json({ error: 'invalid_target' });
  }
  if (!title || !body) return res.status(400).json({ error: 'missing_fields' });

  let recipients = [];
  if (target === 'all') {
    const { rows } = await db.query(`SELECT token, platform FROM fcm_tokens`);
    recipients = rows;
  } else if (target === 'user') {
    const uid = parseInt(target_id, 10);
    if (!Number.isInteger(uid) || uid <= 0) return res.status(400).json({ error: 'invalid_target_id' });
    const { rows } = await db.query(
      `SELECT token, platform FROM fcm_tokens WHERE user_id = $1`, [uid]
    );
    recipients = rows;
  } else {
    // store_subscribers: 다음 이터에서 구독 테이블 도입. 현재는 빈 배열.
    recipients = [];
  }

  // 다음 이터: 여기서 FCM HTTP v1 API 호출. 지금은 queued 상태로만 응답.
  return res.status(202).json({
    status: 'queued',
    target,
    recipient_count: recipients.length,
    title,
    body,
  });
});

module.exports = router;
