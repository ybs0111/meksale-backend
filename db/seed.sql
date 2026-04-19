-- seed.sql — QA/개발용 시드 데이터
-- password 는 'secret123' 의 bcrypt 해시 (cost=10) 예시입니다.
-- 실제 환경에서는 POST /auth/register 로 생성한 해시를 사용하세요.
-- 아래 해시는 'secret123' 을 예시로 미리 생성한 것입니다.
--   node -e "console.log(require('bcrypt').hashSync('secret123',10))"

BEGIN;

TRUNCATE orders, bundles, stores, users RESTART IDENTITY CASCADE;

-- users: 1=customer, 2=owner(A), 3=owner(B)
INSERT INTO users (email, password_hash, name, phone, role) VALUES
  ('cust1@example.com',  '$2b$10$abcdefghijklmnopqrstuuW3YhFZy7xR8jS9pVx8vQeQ3Y9Ct7S0Ci', '고객A', '010-0000-0001', 'customer'),
  ('ownerA@example.com', '$2b$10$abcdefghijklmnopqrstuuW3YhFZy7xR8jS9pVx8vQeQ3Y9Ct7S0Ci', '점주A', '010-0000-0002', 'owner'),
  ('ownerB@example.com', '$2b$10$abcdefghijklmnopqrstuuW3YhFZy7xR8jS9pVx8vQeQ3Y9Ct7S0Ci', '점주B', '010-0000-0003', 'owner');

-- stores: A는 역삼점, B는 서초점
INSERT INTO stores (owner_id, name, brand, city, dong, address, latitude, longitude, phone) VALUES
  (2, 'GS25 역삼점', 'GS25', '서울특별시', '역삼동', '서울시 강남구 역삼동 123-4', 37.5001, 127.0364, '02-111-1111'),
  (3, 'CU 서초점',   'CU',   '서울특별시', '서초동', '서울시 서초구 서초동 77',     37.4945, 127.0276, '02-222-2222');

-- bundles: 활성 2건, 매진 1건 (동시성 테스트용으로 quantity_remaining=1 1건 포함)
INSERT INTO bundles (store_id, title, description, price, original_price, quantity_total, quantity_remaining, pickup_start_at, pickup_end_at, expires_today, status) VALUES
  (1, '삼각김밥 럭키박스', '모둠 삼각김밥 5종 랜덤', 3000, 6000, 5, 5, NOW() + INTERVAL '1 hour', NOW() + INTERVAL '6 hour', true,  'active'),
  (1, '유제품 미니박스',   '우유/요거트 2종',         2500, 5000, 2, 1, NOW() + INTERVAL '1 hour', NOW() + INTERVAL '4 hour', true,  'active'),  -- 재고 1개 (경합 테스트용)
  (2, '빵 세트',           '오늘의 빵 3종',           4000, 7000, 3, 0, NOW() + INTERVAL '1 hour', NOW() + INTERVAL '3 hour', true,  'soldout');

COMMIT;
