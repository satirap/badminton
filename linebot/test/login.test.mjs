// /api/auth — LINE ID token → Firebase custom token · ไม่มี network จริง (LINE verify ปลอม · กุญแจ RSA สร้างในเทสต์)
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { handleAuthRequest } from '../lib/auth.js';
import authApi from '../api/auth.js';
import { fakeFetch, makeSaJson } from './helpers.mjs';

const ORIGIN = 'https://satirap.github.io';
const NOW = 1_800_000_000_000;
const CHANNEL = '1234567890';
const SA = await makeSaJson();
const ENV = { LINE_LOGIN_CHANNEL_ID: CHANNEL, GOOGLE_SERVICE_ACCOUNT_JSON: SA.json };
const CLAIMS = { iss: 'https://access.line.me', aud: CHANNEL, sub: 'Utest0001', exp: NOW / 1000 + 600, name: 'ชื่อทดสอบ' };
const line = (json, status = 200) => fakeFetch([['POST', /^https:\/\/api\.line\.me\/oauth2\/v2\.1\/verify$/, () => ({ status, json })]]);
const req = ({ method = 'POST', origin = ORIGIN, body = { idToken: 'id.token.x' } } = {}) =>
  new Request('https://bot.example.test/api/auth', { method, headers: origin ? { origin } : {},
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) });
const call = (o = {}, f = line(CLAIMS), env = ENV) => handleAuthRequest(req(o), env, { fetchFn: f, now: NOW });
const part = s => JSON.parse(Buffer.from(s, 'base64url').toString());

test('valid ID token -> only {token}, a correctly signed Firebase custom token for line:<sub>', async () => {
  const f = line(CLAIMS);
  const res = await call({}, f);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
  const body = await res.json();
  assert.deepEqual(Object.keys(body), ['token']);
  const form = new URLSearchParams(f.calls[0].body);
  assert.deepEqual([form.get('id_token'), form.get('client_id')], ['id.token.x', CHANNEL]);
  const [h, c, sig] = body.token.split('.');
  assert.deepEqual(part(h), { alg: 'RS256', typ: 'JWT', kid: 'kid1' });
  const email = 'bot@example.iam.gserviceaccount.com';
  assert.deepEqual(part(c), { iss: email, sub: email, uid: 'line:Utest0001', claims: { lname: 'ชื่อทดสอบ', lpic: '' }, iat: NOW / 1000, exp: NOW / 1000 + 3600,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), SA.publicKey, Buffer.from(sig, 'base64url')), 'signature');
});

test('LINE display name: bidi / control / zero-width characters are stripped; blank stays empty', async () => {
  const lname = async name => { const res = await call({}, line({ ...CLAIMS, name })); return part((await res.json()).token.split('.')[1]).claims.lname; };
  assert.equal(await lname('  ส้ม\u202Eโอ\u200B\u2066\n '), 'ส้มโอ');
  for(const blank of ['', '   ', '\u200B\u200E\u202E', '\u00A0\u3000', '\u200D', undefined]) assert.equal(await lname(blank), '');
  assert.equal(await lname('👨\u200D👩 บ้าน'), '👨\u200D👩 บ้าน');
});

test('a body over 8 KB is refused before parsing; LINE is never called', async () => {
  const f = line(CLAIMS);
  for(const body of [{ idToken: 'x', pad: 'y'.repeat(9000) }, 'z'.repeat(20000)]) assert.equal((await call({ body }, f)).status, 413);
  assert.equal(f.calls.length, 0);
});

for(const [label, f] of [
  ['LINE rejects the token', () => line({ error: 'invalid_request', error_description: 'IdToken expired.' }, 400)],
  ['expired', () => line({ ...CLAIMS, exp: NOW / 1000 - 1 })],
  ['wrong aud', () => line({ ...CLAIMS, aud: '999' })],
  ['wrong iss', () => line({ ...CLAIMS, iss: 'https://evil.example.test' })],
  ['no sub', () => line({ ...CLAIMS, sub: undefined })],
]){
  test(`401, no token: ${label}`, async () => {
    const res = await call({}, f());
    assert.equal(res.status, 401);
    assert.equal((await res.json()).token, undefined);
  });
}

test('other origin / no origin / non-POST are refused before LINE is called; preflight is allowed', async () => {
  const f = fakeFetch([]);
  for(const origin of ['https://evil.example.test', null]){
    const res = await call({ origin }, f);
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  }
  assert.equal((await call({ method: 'GET' }, f)).status, 405);
  const pre = await call({ method: 'OPTIONS' }, f);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-headers'), 'content-type');
  assert.equal(f.calls.length, 0);
});

test('ALLOWED_ORIGIN overrides the default', async () => {
  const env = { ...ENV, ALLOWED_ORIGIN: 'https://other.example.test' };
  assert.equal((await call({}, line(CLAIMS), env)).status, 403);
  assert.equal((await call({ origin: 'https://other.example.test' }, line(CLAIMS), env)).status, 200);
});

test('bad body 400 · missing config 503 · LINE down 502', async () => {
  for(const body of ['not json', {}, { idToken: 5 }, { idToken: 'x'.repeat(5000) }]) assert.equal((await call({ body }, fakeFetch([]))).status, 400);
  assert.equal((await call({}, fakeFetch([]), { ...ENV, LINE_LOGIN_CHANNEL_ID: '' })).status, 503);
  assert.equal((await call({}, fakeFetch([]), { LINE_LOGIN_CHANNEL_ID: CHANNEL })).status, 503);
  assert.equal((await call({}, fakeFetch([]))).status, 502);
});

/* ── 5.9 AUTH-T1: ชื่อ/รูป LINE จาก ID token ที่ยืนยันแล้ว ── */
const claimsOf = async (extra, body) => {
  const res = await call({ body: body || { idToken: 'id.token.x' } }, line({ ...CLAIMS, ...extra }));
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.deepEqual(Object.keys(out), ['token'], 'profile is only inside the signed token');
  return part(out.token.split('.')[1]).claims;
};
const PIC = 'https://profile.line-scdn.net/test-picture';

test('AUTH-T1 lname/lpic come from the verified ID token, never from the request body', async () => {
  assert.deepEqual(await claimsOf({ name: 'ปลาทู', picture: PIC }, { idToken: 'id.token.x', name: 'ต้นกล้า', lname: 'ต้นกล้า', picture: 'https://profile.line-scdn.net/other' }),
    { lname: 'ปลาทู', lpic: PIC });
  assert.deepEqual(await claimsOf({ name: undefined, picture: undefined }), { lname: '', lpic: '' });
  assert.deepEqual(await claimsOf({ name: 5, picture: { a: 1 } }), { lname: '', lpic: '' });
});

test('AUTH-T1 lname is cut to 60 UTF-16 units (what the rules count) without breaking emoji', async () => {
  const { lname } = await claimsOf({ name: '🏸'.repeat(70) });
  assert.equal(lname, '🏸'.repeat(30));
});

test('AUTH-T1 a picture from any other host (or not https, or too long) is dropped', async () => {
  for(const picture of ['https://evil.example.test/x.png', 'http://profile.line-scdn.net/x', 'https://profile.line-scdn.net.evil.example.test/x',
    'https://sprofile.line-scdn.net/x', PIC + 'x'.repeat(600), 'javascript:alert(1)'])
    assert.equal((await claimsOf({ picture })).lpic, '', picture.slice(0, 60));
});

test('api/auth logs method and status only', async () => {
  const logs = [], oLog = console.log, oFetch = globalThis.fetch, oEnv = { ...process.env };
  console.log = (...a) => logs.push(a.join(' '));
  globalThis.fetch = line({ ...CLAIMS, exp: Date.now() / 1000 + 600 });
  Object.assign(process.env, ENV);
  try{ assert.equal((await authApi.fetch(req())).status, 200); }
  finally{ console.log = oLog; globalThis.fetch = oFetch; process.env = oEnv; }
  assert.deepEqual(logs, ['[auth] POST 200']);
});
