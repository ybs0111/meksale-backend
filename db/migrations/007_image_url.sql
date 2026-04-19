-- 007_image_url.sql
-- stores / bundles 에 대표 이미지 URL 컬럼 추가.
-- POST /uploads/image 로 업로드한 뒤 반환된 URL 을 저장.
BEGIN;

ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS image_url TEXT;

ALTER TABLE bundles
  ADD COLUMN IF NOT EXISTS image_url TEXT;

COMMIT;
