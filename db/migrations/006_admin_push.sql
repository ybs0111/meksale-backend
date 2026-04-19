-- 006_admin_push.sql
-- (1) stores.approval_status — 관리자 승인 워크플로우
-- (2) fcm_tokens 테이블 — 푸시 알림 수신자 스켈레톤 (실제 FCM 연동은 다음 이터)
BEGIN;

-- (1) stores 승인 상태
ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) NOT NULL DEFAULT 'pending_approval';

-- 기존 레코드는 운영 중인 점포이므로 'approved' 로 back-fill.
UPDATE stores SET approval_status = 'approved'
  WHERE approval_status = 'pending_approval' AND created_at < NOW();

ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_approval_status_check;
ALTER TABLE stores ADD CONSTRAINT stores_approval_status_check
  CHECK (approval_status IN ('pending_approval','approved','rejected'));

ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS approved_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_by  BIGINT REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_stores_approval_status ON stores(approval_status);

-- (2) FCM 토큰 등록 테이블
CREATE TABLE IF NOT EXISTS fcm_tokens (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token       VARCHAR(500) NOT NULL,
  platform    VARCHAR(20) NOT NULL CHECK (platform IN ('ios','android','web')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (token)
);
CREATE INDEX IF NOT EXISTS idx_fcm_tokens_user ON fcm_tokens(user_id);

COMMIT;
