-- 001_init.sql
BEGIN;

CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  email         VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  name          VARCHAR(100) NOT NULL,
  phone         VARCHAR(20)  NOT NULL,
  role          VARCHAR(20)  NOT NULL CHECK (role IN ('customer','owner')),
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
  dong       VARCHAR(50)  NOT NULL,
  address    VARCHAR(500) NOT NULL,
  latitude   NUMERIC(10,7),
  longitude  NUMERIC(10,7),
  phone      VARCHAR(20),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_stores_city_dong ON stores(city, dong);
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
  status             VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','soldout','closed')),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (pickup_end_at > pickup_start_at)
);
CREATE INDEX IF NOT EXISTS idx_bundles_store_status ON bundles(store_id, status);
CREATE INDEX IF NOT EXISTS idx_bundles_expires ON bundles(expires_today, status);

CREATE TABLE IF NOT EXISTS orders (
  id           BIGSERIAL PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  bundle_id    BIGINT NOT NULL REFERENCES bundles(id) ON DELETE RESTRICT,
  store_id     BIGINT NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
  quantity     INTEGER NOT NULL CHECK (quantity > 0),
  total_price  INTEGER NOT NULL CHECK (total_price >= 0),
  pickup_code  VARCHAR(10) NOT NULL,
  status       VARCHAR(20) NOT NULL DEFAULT 'paid' CHECK (status IN ('paid','picked_up','canceled','expired')),
  picked_up_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_bundle ON orders(bundle_id);
CREATE INDEX IF NOT EXISTS idx_orders_store_status ON orders(store_id, status);

COMMIT;
