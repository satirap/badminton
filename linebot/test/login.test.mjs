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
  assert.deepEqual(part(c), { iss: email, sub: email, uid: 'line:Utest0001', iat: NOW / 1000, exp: NOW / 1000 + 3600,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), SA.publicKey, Buffer.from(sig, 'base64url')), 'signature');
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

test('api/auth logs method and status only', async () => {
  const logs = [], oLog = console.log, oFetch = globalThis.fetch, oEnv = { ...process.env };
  console.log = (...a) => logs.push(a.join(' '));
  globalThis.fetch = line({ ...CLAIMS, exp: Date.now() / 1000 + 600 });
  Object.assign(process.env, ENV);
  try{ assert.equal((await authApi.fetch(req())).status, 200); }
  finally{ console.log = oLog; globalThis.fetch = oFetch; process.env = oEnv; }
  assert.deepEqual(logs, ['[auth] POST 200']);
});
