// Kakao Pay 클라이언트 래퍼.
//
// 실제 카카오페이 Open API(/v1/payment/ready, /approve, /cancel) 호출은
// KAKAOPAY_ADMIN_KEY, KAKAOPAY_CID 환경 변수가 설정된 경우에만 수행한다.
// 미설정 상태(로컬/CI) 에서는 결제 성공을 가정한 stub 응답을 반환해 QA 가
// 주문 생성 → pending → approve 플로우를 즉시 검증할 수 있게 한다.
//
// 테스트용 훅:
//   - __setTestHook({ ready, approve, cancel }) 로 개별 메서드를 override 할 수 있다.
//     실패 경로(EC-22 결제 승인 실패 시 재고 복구) 검증용. 각 hook 은 throw 또는 반환 가능.
//     함수 참조가 설정되면 stub/실제 호출 대신 hook 결과를 사용한다.
//   - __resetTestHook() 로 훅을 해제한다.
//   - 프로덕션에서는 absolutely NOT. 테스트 환경에서만 사용할 것.

const CID = process.env.KAKAOPAY_CID || 'TC0ONETIME';
const ADMIN_KEY = process.env.KAKAOPAY_ADMIN_KEY || '';
const BASE = process.env.KAKAOPAY_BASE || 'https://kapi.kakao.com';

const testHook = { ready: null, approve: null, cancel: null };

function __setTestHook(hook) {
  if (!hook) return;
  if ('ready' in hook) testHook.ready = hook.ready;
  if ('approve' in hook) testHook.approve = hook.approve;
  if ('cancel' in hook) testHook.cancel = hook.cancel;
}

function __resetTestHook() {
  testHook.ready = null;
  testHook.approve = null;
  testHook.cancel = null;
}

function stubEnabled() {
  return !ADMIN_KEY; // 관리자 키가 없으면 stub 모드
}

async function callKakao(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `KakaoAK ${ADMIN_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
    },
    body: new URLSearchParams(body).toString(),
  });
  const json = await res.json();
  if (!res.ok) {
    const err = new Error(`kakao_${path}_failed`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

async function ready({ orderId, userId, itemName, quantity, totalAmount }) {
  if (testHook.ready) return testHook.ready({ orderId, userId, itemName, quantity, totalAmount });
  if (stubEnabled()) {
    return {
      tid: `STUB_TID_${orderId}`,
      redirectUrl: `https://stub.kakaopay.local/approve?order_id=${orderId}`,
      raw: { stub: true, orderId, itemName, quantity, totalAmount },
    };
  }
  const resp = await callKakao('/v1/payment/ready', {
    cid: CID,
    partner_order_id: String(orderId),
    partner_user_id: String(userId),
    item_name: itemName,
    quantity: String(quantity),
    total_amount: String(totalAmount),
    vat_amount: '0',
    tax_free_amount: '0',
    approval_url: `${process.env.APP_BASE_URL}/payments/kakao/return?status=success&order_id=${orderId}`,
    cancel_url: `${process.env.APP_BASE_URL}/payments/kakao/return?status=cancel&order_id=${orderId}`,
    fail_url: `${process.env.APP_BASE_URL}/payments/kakao/return?status=fail&order_id=${orderId}`,
  });
  return {
    tid: resp.tid,
    redirectUrl: resp.next_redirect_mobile_url || resp.next_redirect_pc_url,
    raw: resp,
  };
}

async function approve({ tid, orderId, userId, pgToken, totalAmount }) {
  if (testHook.approve) return testHook.approve({ tid, orderId, userId, pgToken, totalAmount });
  if (stubEnabled()) {
    return { aid: `STUB_AID_${orderId}`, tid, approved_at: new Date().toISOString(), stub: true };
  }
  return callKakao('/v1/payment/approve', {
    cid: CID,
    tid,
    partner_order_id: String(orderId),
    partner_user_id: String(userId),
    pg_token: pgToken,
    total_amount: String(totalAmount),
  });
}

async function cancel({ tid, amount }) {
  if (testHook.cancel) return testHook.cancel({ tid, amount });
  if (stubEnabled()) {
    return { tid, canceled_amount: { total: amount }, stub: true };
  }
  return callKakao('/v1/payment/cancel', {
    cid: CID,
    tid,
    cancel_amount: String(amount),
    cancel_tax_free_amount: '0',
  });
}

module.exports = { ready, approve, cancel, stubEnabled, __setTestHook, __resetTestHook };
