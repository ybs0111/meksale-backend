# Backend Tests

## kakao mock hook

결제 승인 실패 경로(EC-22 — 재고 복구)를 검증하려면 `kakao.__setTestHook` 으로 `approve`/`ready`/`cancel` 를 override 한다.

```js
const kakao = require('../src/payments/kakao');

// 승인 실패 시뮬레이션
kakao.__setTestHook({
  approve: async () => {
    const err = new Error('kakao_approve_failed');
    err.status = 400;
    err.body = { error_code: -780, msg: 'pg_token mismatch' };
    throw err;
  },
});

// ... POST /payments/kakao/approve 호출 → 502 payment_approve_failed + 재고 복구 확인
//     bundle.quantity_remaining 이 주문 직전 값으로 돌아왔는지 SELECT 검증

kakao.__resetTestHook();
```

훅은 함수 참조가 설정되어 있으면 stub 모드/실제 PG 호출보다 **우선** 적용된다.
프로덕션 코드 경로에서는 절대 호출하지 말 것.

## 실행 가이드

현 이터에서는 러너 의존성을 추가하지 않고 `node --test` 또는 ad-hoc
harness 로 실행한다. 예:

```bash
node backend/tests/payments.approve-fail.test.js
```

테스트는 실제 PG(postgres) 를 사용하며 `DATABASE_URL`, `JWT_SECRET` 이 설정되어 있어야 한다.
`KAKAOPAY_ADMIN_KEY` 는 미설정 상태여야 mock hook 이 stub 을 대체한다.
