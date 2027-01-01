// helper สำหรับเทสต์ — ไม่มี network จริงเด็ดขาด: fetch ปลอมจะ throw เมื่อเจอ URL ที่ไม่ได้ประกาศ
import crypto from 'node:crypto';

export function fakeFetch(routes){
  const calls = [];
  const fn = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const u = String(url);
    for(const [m, re, handler] of routes){
      if(m === method && re.test(u)){
        const call = { method, url: u, headers: init.headers || {}, body: init.body, init };
        calls.push(call);
        const r = await handler(call);
        const status = r.status ?? 200;
        if(r.bytes) return new Response(r.bytes, { status });
        if(r.json !== undefined) return new Response(JSON.stringify(r.json), { status, headers: { 'content-type': 'application/json' } });
        return new Response(r.text ?? '', { status });
      }
    }
    throw new Error(`UNSTUBBED fetch ${method} ${u}`);
  };
  fn.calls = calls;
  return fn;
}

export async function signedBody(secret, obj){
  const rawBody = JSON.stringify(obj);
  const signature = crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
  return { rawBody, signature };
}

/** SA JSON ปลอม (กุญแจสร้างใหม่ในเทสต์ ไม่ใช่ของจริง) */
export async function makeSaJson(){
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  return { json: JSON.stringify({ client_email: 'bot@example.iam.gserviceaccount.com', private_key_id: 'kid1', private_key: pem }),
           publicKey };
}

/** QR สลิปปลอมที่ parseSlipQr ยอมรับ */
export function makeQr(transRef = 'TESTREF1234567890AB'){
  const sub = `000600000101030040216${'x'.repeat(0)}`.slice(0, 0) +
    '00' + '06' + '000001' + '01' + '03' + '004' + '02' + String(transRef.length).padStart(2, '0') + transRef;
  return `00${String(sub.length).padStart(2, '0')}${sub}`;
}

export const baseEnv = {
  LINE_CHANNEL_SECRET: 'test-secret', LINE_CHANNEL_ACCESS_TOKEN: 'test-token',
  FIREBASE_PROJECT_ID: 'test-proj', FIREBASE_API_KEY: 'test-key', LINE_GROUP_ID: 'Gtest',
};

export function imageEvent(){
  return { events: [{ type: 'message', replyToken: 'rt1', source: { type: 'group', groupId: 'Gtest', userId: 'Utest' },
    message: { type: 'image', id: 'm1', contentProvider: { type: 'line' } } }] };
}

/** routes พื้นฐานของ flow รับสลิป (LINE + Firestore) · extra = routes ของ provider */
export function slipFlowRoutes(extra, state = {}){
  return [
    ['GET',  /api-data\.line\.me\/v2\/bot\/message\/m1\/content/, () => ({ bytes: new Uint8Array([1, 2, 3]) })],
    ['GET',  /api\.line\.me\/v2\/bot\/group\/Gtest\/member\/Utest/, () => ({ json: { displayName: 'ชื่อไลน์ทดสอบ' } })],
    ['GET',  /firestore\.googleapis\.com\/.*slip_payments\/TESTREF/, () => ({ status: 404 })],
    ['POST', /firestore\.googleapis\.com\/.*slip_payments\?documentId=TESTREF/, req => { state.created = JSON.parse(req.body); return { json: {} }; }],
    ['POST', /api\.line\.me\/v2\/bot\/message\/reply/, req => { (state.replies ||= []).push(JSON.parse(req.body).messages[0].text); return { json: {} }; }],
    ...extra,
  ];
}
