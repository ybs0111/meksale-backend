-- 005_reviews_hours.sql
-- 리뷰/평점 + 점포 운영시간.
--  (1) stores.rating_avg / review_count 컬럼
--  (2) stores.open_time / close_time
--  (3) reviews 테이블 + 트리거로 rating_avg / review_count 자동 갱신
BEGIN;

-- (1) 평점 요약 컬럼 (역정규화: 집계 쿼리 비용 회피)
ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS rating_avg NUMERIC(2,1) NOT NULL DEFAULT 0.0
    CHECK (rating_avg >= 0 AND rating_avg <= 5),
  ADD COLUMN IF NOT EXISTS review_count INTEGER NOT NULL DEFAULT 0
    CHECK (review_count >= 0);

-- (2) 운영시간. 자정 넘김 (예: 22:00 ~ 02:00) 은 close_time < open_time 으로 표현 허용.
ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS open_time  TIME,
  ADD COLUMN IF NOT EXISTS close_time TIME;

-- (3) reviews 테이블. 고객 1명 × 점포 1개 = 리뷰 1건 (UNIQUE).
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
CREATE INDEX IF NOT EXISTS idx_reviews_user  ON reviews(user_id);

-- 집계 재계산 함수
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
    IF TG_OP = 'UPDATE' AND NEW.store_id <> OLD.store_id THEN
      PERFORM recalc_store_rating(OLD.store_id);
    END IF;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_reviews_after_change ON reviews;
CREATE TRIGGER trg_reviews_after_change
AFTER INSERT OR UPDATE OR DELETE ON reviews
FOR EACH ROW EXECUTE FUNCTION reviews_after_change();

COMMIT;
