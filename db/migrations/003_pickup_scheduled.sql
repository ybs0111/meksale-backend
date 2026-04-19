-- 003_pickup_scheduled.sql
-- 사용자가 주문 시 선택한 30분 단위 픽업 슬롯을 저장.
-- 검증(범위/슬롯/과거)은 애플리케이션 레이어에서 수행하되, NOT NULL + bundle 범위 보장은 DB 에서 가드.
BEGIN;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS pickup_scheduled_at TIMESTAMPTZ;

-- 기존(레거시) 행은 정확한 슬롯이 없으므로 NULL 허용 상태로 둔다.
-- 신규 주문은 애플리케이션이 항상 채워 넣는다.
CREATE INDEX IF NOT EXISTS idx_orders_pickup_scheduled
  ON orders (pickup_scheduled_at)
  WHERE pickup_scheduled_at IS NOT NULL;

COMMIT;
