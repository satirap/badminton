import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { handleWebhook } from '../lib/core.js';
import { _resetAuthCache } from '../lib/gauth.js';
import { fakeFetch, signedBody, makeQr, makeSaJson, baseEnv, imageEvent, slipFlowRoutes } from './helpers.mjs';

const QR = makeQr();
const S2G = { SLIP_PROVIDER: 'slip2go', SLIP2GO_SECRET: 's' };
const DATA = { transRef: 'TESTREF1234567890AB', amount: 120, sender: { bank: { id: '004' }, account: { name: { th: 'ทดสอบ' } } }, receiver: { account: {} } };
const s2g = [['POST', /connect\.slip2go\.com/, () => ({ json: { code: '200000', data: DATA } })]];
const fsCalls = f => f.calls.filter(c => /firestore\.googleapis\.com/.test(c.url));
const run = async (env, f) => handleWebhook(await signedBody(baseEnv.LINE_CHANNEL_SECRET, imageEvent()),
  { ...baseEnv, ...S2G, ...env }, { fetchFn: f, decodeQr: () => QR, now: Date.now() });

test('no SA env: key= on every Firestore URL, no Authorization header', async () => {
  _resetAuthCache();
  const f = fakeFetch(slipFlowRoutes(s2g));
  await run({}, f);
  assert.ok(fsCalls(f).length >= 2);
  for(const c of fsCalls(f)){
    assert.match(c.url, /[?&]key=test-key/);
    assert.equal(c.headers.authorization, undefined);
  }
});

test('SA env: JWT verifies, Bearer on Firestore, no key=, token cached across calls', async () => {
  _resetAuthCache();
  const { json, publicKey } = await makeSaJson();
  const tokenRoute = [['POST', /oauth2\.googleapis\.com\/token/, () => ({ json: { access_token: 'tok-1', expires_in: 3600 } })]];
  const f = fakeFetch([...slipFlowRoutes(s2g), ...tokenRoute]);
  await run({ GOOGLE_SERVICE_ACCOUNT_JSON: json }, f);
  await run({ GOOGLE_SERVICE_ACCOUNT_JSON: json }, f);
  const tok = f.calls.filter(c => /oauth2/.test(c.url));
  assert.equal(tok.length, 1, 'token endpoint called once (cached)');
  const form = new URLSearchParams(tok[0].body);
  assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const [h, c, sig] = form.get('assertion').split('.');
  const ok = crypto.verify('sha256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(sig, 'base64url'));
  assert.ok(ok, 'signature verifies with the public key');
  const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
  assert.equal(claims.iss, 'bot@example.iam.gserviceaccount.com');
  assert.equal(claims.aud, 'https://oauth2.googleapis.com/token');
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/datastore');
  assert.equal(JSON.parse(Buffer.from(h, 'base64url').toString()).alg, 'RS256');
  for(const x of fsCalls(f)){
    assert.equal(x.headers.authorization, 'Bearer tok-1');
    assert.doesNotMatch(x.url, /key=/);
  }
});

test('base64-encoded SA JSON is accepted', async () => {
  _resetAuthCache();
  const { json } = await makeSaJson();
  const f = fakeFetch([...slipFlowRoutes(s2g),
    ['POST', /oauth2\.googleapis\.com\/token/, () => ({ json: { access_token: 'tok-2', expires_in: 3600 } })]]);
  await run({ GOOGLE_SERVICE_ACCOUNT_JSON: Buffer.from(json).toString('base64') }, f);
  assert.equal(fsCalls(f)[0].headers.authorization, 'Bearer tok-2');
});
