-- 002_geo_payments.sql
-- 기획 결정 반영:
--  (2) GPS 위치 검색 → PostGIS 도입
--  (3) 시/구/동 3단계 지원 → stores.district 추가
--  (4) 결제 앱 연동(MVP pending→paid) → payments 테이블 + orders.status 'pending' 확장
BEGIN;

-- (2) PostGIS
CREATE EXTENSION IF NOT EXISTS postgis;

-- (3) 시/구/동 3단계. 기존 dong 은 그대로 두고 district(구) 추가.
ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS district VARCHAR(50);

-- (2) stores.geom (Point, WGS84). latitude/longitude 로부터 채워서 공간 인덱스 활용.
ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS geom geography(Point, 4326);

-- 기존 레코드 보정: latitude/longitude 가 있으면 geom 채우기.
UPDATE stores
   SET geom = ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)::geography
 WHERE geom IS NULL AND latitude IS NOT NULL AND longitude IS NOT NULL;

-- 공간 인덱스 (GIST)
CREATE INDEX IF NOT EXISTS idx_stores_geom ON stores USING GIST (geom);

-- 3단계 지역 인덱스
CREATE INDEX IF NOT EXISTS idx_stores_city_district_dong ON stores (city, district, dong);

-- 위경도 변경 시 geom 자동 동기화 트리거
CREATE OR REPLACE FUNCTION stores_sync_geom() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.latitude IS NOT NULL AND NEW.longitude IS NOT NULL THEN
    NEW.geom = ST_SetSRID(ST_MakePoint(NEW.longitude, NEW.latitude), 4326)::geography;
  ELSE
    NEW.geom = NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_stores_sync_geom ON stores;
CREATE TRIGGER trg_stores_sync_geom
BEFORE INSERT OR UPDATE OF latitude, longitude ON stores
FOR EACH ROW EXECUTE FUNCTION stores_sync_geom();

-- (4) orders.status 에 'pending' 추가 (결제 승인 대기)
--   기존 CHECK 제약을 재작성.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending','paid','picked_up','canceled','expired'));

-- 신규 주문은 기본적으로 'pending' 으로 생성 (결제 승인 후 paid 전환)
ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'pending';

-- (4) payments 테이블 — 카카오페이/토스페이 등 외부 PG 연동 기록
CREATE TABLE IF NOT EXISTS payments (
  id              BIGSERIAL PRIMARY KEY,
  order_id        BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider        VARCHAR(20) NOT NULL CHECK (provider IN ('kakaopay','tosspay')),
  provider_tid    VARCHAR(100),             -- PG 발급 거래 ID
  amount          INTEGER NOT NULL CHECK (amount >= 0),
  status          VARCHAR(20) NOT NULL DEFAULT 'ready'
                  CHECK (status IN ('ready','approved','canceled','failed')),
  ready_payload   JSONB,                    -- /ready 응답 (redirect URL 등)
  approve_payload JSONB,                    -- /approve 응답 (승인 원본)
  approved_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_tid ON payments(provider, provider_tid);

COMMIT;
