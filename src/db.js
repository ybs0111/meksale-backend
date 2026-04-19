const { Pool, types } = require('pg');

// pg는 기본적으로 BIGINT(oid=20)와 NUMERIC(oid=1700)을 문자열로 반환한다.
// 우리 스키마의 id/외래키(BIGSERIAL), price/quantity(INTEGER)는 안전하게 number로 다뤄야
// JWT sub(number)와의 엄격 비교 및 산술 연산이 정상 동작한다.
// (latitude/longitude NUMERIC은 문자열로 두어도 애플리케이션 로직에 영향 없음)
types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

// 각 커넥션이 풀에 합류할 때 세션 타임아웃을 고정한다.
// - lock_timeout: FOR UPDATE 대기 상한. 초과 시 PG 에러 55P03.
// - statement_timeout: 전체 문장 실행 상한.
// - idle_in_transaction_session_timeout: 커넥션 누수 방어.
pool.on('connect', (client) => {
  client.query(`
    SET lock_timeout = '3s';
    SET statement_timeout = '10s';
    SET idle_in_transaction_session_timeout = '10s';
  `).catch((err) => {
    console.error('failed to set session timeouts:', err);
  });
});

// PostgreSQL 에러 → HTTP 매핑 헬퍼.
// 라우터의 catch 블록에서 공통으로 사용한다.
//   55P03 lock_not_available  → 503 lock_timeout
//   57014 query_canceled (statement_timeout) → 503 statement_timeout
function mapPgError(err) {
  if (!err || !err.code) return null;
  if (err.code === '55P03') return { status: 503, error: 'lock_timeout' };
  if (err.code === '57014') return { status: 503, error: 'statement_timeout' };
  return null;
}

module.exports = {
  query: (text, params) => pool.query(text, params),
  getClient: () => pool.connect(),
  pool,
  mapPgError,
};
