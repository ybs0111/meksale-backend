# Backend — 편의점 묶음 판매 앱

## 로컬 개발 환경 구동

### 1. PostgreSQL 기동 (Docker)
```bash
docker run -d --name cvs-bundle-pg \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=cvs_bundle \
  -p 5432:5432 \
  postgres:15
```

### 2. 스키마 + 시드 적용
```bash
# 스키마
psql "postgres://postgres:postgres@localhost:5432/cvs_bundle" \
  -f db/migrations/001_init.sql

# 시드 (QA 기본 계정/점포/번들)
psql "postgres://postgres:postgres@localhost:5432/cvs_bundle" \
  -f db/seed.sql
```

### 3. 환경변수
```bash
cp .env.example .env
# DATABASE_URL, JWT_SECRET 설정 필수 (미설정 시 기동 거부)
```

### 4. 서버 실행
```bash
npm install
npm start   # http://localhost:4000
```

### 헬스체크
```bash
curl http://localhost:4000/health
# {"ok":true}
```

## 테스트 계정 (seed.sql 기준)

비밀번호는 모두 `secret123` 입니다. 단, 시드의 bcrypt 해시는 placeholder 이므로
QA 로그인 테스트 시 `POST /auth/register` 로 직접 신규 계정을 생성하거나, 아래 명령으로
해시를 재생성해 업데이트하세요.

```bash
node -e "console.log(require('bcrypt').hashSync('secret123',10))"
```

| id | email | role | 비고                  |
|----|-------|------|-----------------------|
| 1  | cust1@example.com  | customer | 고객                 |
| 2  | ownerA@example.com | owner    | GS25 역삼점 소유(id=1) |
| 3  | ownerB@example.com | owner    | CU 서초점 소유(id=2)   |

## 주요 테스트 포인트

- 번들 id=2 (GS25 역삼점 '유제품 미니박스') 는 잔여 1개 → 동시 주문 경합 테스트용.
- 번들 id=3 (CU 서초점 '빵 세트') 는 `soldout` → GET /bundles 에서 미노출 확인.
