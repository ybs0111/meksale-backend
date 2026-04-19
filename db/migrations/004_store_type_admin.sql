-- 004_store_type_admin.sql
-- 앱 이름 확정: 먹세일존 (MeokSaleZone). 업종 확대 + 관리자 역할 도입.
--  (1) users.role 에 'admin' 추가 (기존 CHECK 재작성)
--  (2) stores.store_type 컬럼 추가 (업종 7종)
--  (3) store_type 인덱스
BEGIN;

-- (1) users.role 확장
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('customer','owner','admin'));

-- (2) stores.store_type — 업종 분류
-- 기존 데이터는 편의점 전용이었으므로 'convenience_store' 로 back-fill.
ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS store_type VARCHAR(30) NOT NULL DEFAULT 'convenience_store';

ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_store_type_check;
ALTER TABLE stores ADD CONSTRAINT stores_store_type_check
  CHECK (store_type IN (
    'convenience_store',
    'restaurant',
    'bakery',
    'grocery',
    'chinese',
    'cafe',
    'other'
  ));

-- (3) 업종 필터 인덱스
CREATE INDEX IF NOT EXISTS idx_stores_store_type ON stores (store_type);

COMMIT;
