-- 먹세일존 전체 마이그레이션 (001 ~ 007 통합)
-- Supabase SQL Editor에 붙여넣고 Run 클릭

-- ===================== 001: 기본 테이블 =====================
CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  email         VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  name          VARCHAR(100) NOT NULL,
  phone         VARCHAR(20)  NOT NULL,
  role          VARCHAR(20)  NOT NULL DEFAULT 'customer',
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

CREATE TABLE IF NOT EXISTS stores (
  id         BIGSERIAL PRIMARY KEY,
  owner_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       VARCHAR(200) NOT NULL,
  brand      VARCHAR(50)  NOT NULL,
  city       VARCHAR(50)  NOT NULL,
  district   VARCHAR(50),
  dong       VARCHAR(50)  NOT NULL,
  address    VARCHAR(500) NOT NULL,
  latitude   NUMERIC(10,7),
  longitude  NUMERIC(10,7),
  phone      VARCHAR(20),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_stores_owner ON stores(owner_id);

CREATE TABLE IF NOT EXISTS bundles (
  id                 BIGSERIAL PRIMARY KEY,
  store_id           BIGINT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  title              VARCHAR(200) NOT NULL,
  description        TEXT,
  price              INTEGER NOT NULL CHECK (price >= 0),
  original_price     INTEGER CHECK (original_price >= 0),
  quantity_total     INTEGER NOT NULL CHECK (quantity_total >= 0),
  quantity_remaining INTEGER NOT NULL CHECK (quantity_remaining >= 0),
  pickup_start_at    TIMESTAMPTZ NOT NULL,
  pickup_end_at      TIMESTAMPTZ NOT NULL,
  expires_today      BOOLEAN NOT NULL DEFAULT FALSE,
  status             VARCHAR(20) NOT NULL DEFAULT 'active',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (pickup_end_at > pickup_start_at)
);
CREATE INDEX IF NOT EXISTS idx_bundles_store_status ON bundles(store_id, status);

CREATE TABLE IF NOT EXISTS orders (
  id                   BIGSERIAL PRIMARY KEY,
  user_id              BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  bundle_id            BIGINT NOT NULL REFERENCES bundles(id) ON DELETE RESTRICT,
  store_id             BIGINT NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
  quantity             INTEGER NOT NULL CHECK (quantity > 0),
  total_price          INTEGER NOT NULL CHECK (total_price >= 0),
  pickup_code          VARCHAR(10) NOT NULL,
  status               VARCHAR(20) NOT NULL DEFAULT 'pending',
  picked_up_at         TIMESTAMPTZ,
  pickup_scheduled_at  TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_bundle ON orders(bundle_id);
CREATE INDEX IF NOT EXISTS idx_orders_store_status ON orders(store_id, status);

-- ===================== 002: PostGIS + 결제 =====================
CREATE EXTENSION IF NOT EXISTS postgis;

ALTER TABLE stores ADD COLUMN IF NOT EXISTS geom geography(Point, 4326);
CREATE INDEX IF NOT EXISTS idx_stores_geom ON stores USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_stores_city_district_dong ON stores (city, district, dong);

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

CREATE TABLE IF NOT EXISTS payments (
  id              BIGSERIAL PRIMARY KEY,
  order_id        BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider        VARCHAR(20) NOT NULL,
  provider_tid    VARCHAR(100),
  amount          INTEGER NOT NULL CHECK (amount >= 0),
  status          VARCHAR(20) NOT NULL DEFAULT 'ready',
  ready_payload   JSONB,
  approve_payload JSONB,
  approved_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);

-- ===================== 004: 업종 + 관리자 역할 =====================
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('customer','owner','admin'));

ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS store_type VARCHAR(30) NOT NULL DEFAULT 'convenience_store';
ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_store_type_check;
ALTER TABLE stores ADD CONSTRAINT stores_store_type_check
  CHECK (store_type IN ('convenience_store','restaurant','bakery','grocery','chinese','cafe','other'));
CREATE INDEX IF NOT EXISTS idx_stores_store_type ON stores (store_type);

-- ===================== 005: 리뷰 + 운영시간 =====================
ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS rating_avg NUMERIC(2,1) NOT NULL DEFAULT 0.0,
  ADD COLUMN IF NOT EXISTS review_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS open_time  TIME,
  ADD COLUMN IF NOT EXISTS close_time TIME;

CREATE TABLE IF NOT EXISTS reviews (
  id          BIGSERIAL PRIMARY KEY,
  store_id    BIGINT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment     TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (store_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_reviews_store ON reviews(store_id, created_at DESC);

CREATE OR REPLACE FUNCTION recalc_store_rating(p_store_id BIGINT) RETURNS VOID AS $$
BEGIN
  UPDATE stores
     SET rating_avg = COALESCE((SELECT ROUND(AVG(rating)::numeric, 1) FROM reviews WHERE store_id = p_store_id), 0.0),
         review_count = (SELECT COUNT(*) FROM reviews WHERE store_id = p_store_id),
         updated_at = NOW()
   WHERE id = p_store_id;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION reviews_after_change() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM recalc_store_rating(OLD.store_id);
  ELSE
    PERFORM recalc_store_rating(NEW.store_id);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_reviews_after_change ON reviews;
CREATE TRIGGER trg_reviews_after_change
AFTER INSERT OR UPDATE OR DELETE ON reviews
FOR EACH ROW EXECUTE FUNCTION reviews_after_change();

-- ===================== 006: 관리자 승인 + FCM =====================
ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS approved_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_by     BIGINT REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT;

ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_approval_status_check;
ALTER TABLE stores ADD CONSTRAINT stores_approval_status_check
  CHECK (approval_status IN ('pending_approval','approved','rejected'));

CREATE INDEX IF NOT EXISTS idx_stores_approval_status ON stores(approval_status);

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

-- ===================== 007: 이미지 URL =====================
ALTER TABLE stores  ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE bundles ADD COLUMN IF NOT EXISTS image_url TEXT;
