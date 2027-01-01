import test from 'node:test';
import assert from 'node:assert/strict';
import { verifySlip, handleWebhook } from '../lib/core.js';
import { fakeFetch, signedBody, makeQr, baseEnv, imageEvent, slipFlowRoutes } from './helpers.mjs';

const QR = makeQr();
const S2G = { SLIP_PROVIDER: 'slip2go', SLIP2GO_SECRET: 's', SLIP2GO_BASE_URL: 'https://s2g.example/' };
const DATA = {
  transRef: 'TESTREF1234567890AB', amount: 120, dateTime: '2027-01-02T03:04:05.000Z',
  sender: { bank: { id: '004' }, account: { name: { th: 'นางสาว ทดสอบ ใจดี' } } },
  receiver: { account: { name: { th: 'น.ส. ผู้รับ ทดสอบ' }, bank: { account: 'xxx-x-x1234-x' } } },
};
const route = (body, status = 200) => [['POST', /s2g\.example\/api\/verify-slip\/qr-code\/info/, () => ({ status, json: body })]];

test('200000 maps every field', async () => {
  const f = fakeFetch(route({ code: '200000', data: DATA }));
  const v = await verifySlip(QR, S2G, f);
  assert.equal(v.ok, true);
  assert.deepEqual(v.slip, { transRef: DATA.transRef, amount: 120, senderName: 'นางสาว ทดสอบ ใจดี', sendingBank: '004',
    receiverName: 'น.ส. ผู้รับ ทดสอบ', receiverAccount: 'xxx-x-x1234-x', transAt: DATA.dateTime });
});

test('receiverAccount falls back to proxy; amount string -> number', async () => {
  const d = { ...DATA, amount: '120.50', receiver: { account: { name: { en: 'Rcv' }, proxy: { account: '0812345678' } } } };
  const v = await verifySlip(QR, S2G, fakeFetch(route({ code: '200000', data: d })));
  assert.equal(v.slip.amount, 120.5);
  assert.equal(v.slip.receiverAccount, '0812345678');
  assert.equal(v.slip.receiverName, 'Rcv');
});

test('200200 ok', async () => {
  const v = await verifySlip(QR, S2G, fakeFetch(route({ code: '200200', data: DATA })));
  assert.equal(v.ok, true); assert.equal(v.providerDup, false);
});

test('200500 -> fake; handleWebhook replies reject and never creates a doc', async () => {
  const state = {};
  const f = fakeFetch(slipFlowRoutes(route({ code: '200500', message: 'fraud' }), state));
  const req = await signedBody(baseEnv.LINE_CHANNEL_SECRET, imageEvent());
  const out = await handleWebhook(req, { ...baseEnv, ...S2G }, { fetchFn: f, decodeQr: () => QR, now: Date.now() });
  assert.deepEqual(out.results, ['rejected:200500']);
  assert.equal(state.created, undefined);
  assert.ok(state.replies[0].startsWith('❌'));
  assert.ok(!f.calls.some(c => c.method === 'POST' && /documentId/.test(c.url)));
});

test('200404 -> stored unverified with the new reply text', async () => {
  const state = {};
  const f = fakeFetch(slipFlowRoutes(route({ code: '200404', message: 'not found' }), state));
  const req = await signedBody(baseEnv.LINE_CHANNEL_SECRET, imageEvent());
  const out = await handleWebhook(req, { ...baseEnv, ...S2G }, { fetchFn: f, decodeQr: () => QR, now: Date.now() });
  assert.deepEqual(out.results, ['stored-unverified:200404']);
  assert.equal(state.created.fields.verified.booleanValue, false);
  assert.equal(state.created.fields.verifyError.stringValue, '200404');
  assert.equal(state.created.fields.providerDup.booleanValue, false);
  assert.match(state.replies[0], /ธนาคารยังไม่ยืนยันรายการ/);
});

test('200501 with data -> verified + providerDup', async () => {
  const state = {};
  const f = fakeFetch(slipFlowRoutes(route({ code: '200501', data: DATA }), state));
  const req = await signedBody(baseEnv.LINE_CHANNEL_SECRET, imageEvent());
  await handleWebhook(req, { ...baseEnv, ...S2G }, { fetchFn: f, decodeQr: () => QR, now: Date.now() });
  assert.equal(state.created.fields.verified.booleanValue, true);
  assert.equal(state.created.fields.providerDup.booleanValue, true);
});

test('200501 without data -> unverified', async () => {
  const v = await verifySlip(QR, S2G, fakeFetch(route({ code: '200501' })));
  assert.equal(v.ok, false); assert.equal(v.fake, false); assert.equal(v.code, '200501');
});

test('401001 / 429000 / 500 non-json / network throw -> unverified, not fake', async () => {
  for(const [body, status, code] of [[{ code: '401001' }, 401, '401001'], [{ code: '429000' }, 429, '429000']]){
    const v = await verifySlip(QR, S2G, fakeFetch(route(body, status)));
    assert.equal(v.ok, false); assert.equal(v.fake, false); assert.equal(v.code, code);
  }
  const f500 = fakeFetch([['POST', /s2g\.example/, () => ({ status: 500, text: '<html>oops' })]]);
  const v500 = await verifySlip(QR, S2G, f500);
  assert.equal(v500.code, 'http_500'); assert.equal(v500.fake, false);
  const vNet = await verifySlip(QR, S2G, fakeFetch([]));   // unstubbed -> throws
  assert.equal(vNet.code, 'network'); assert.equal(vNet.fake, false);
});

test('missing secret -> no_config; base URL defaults to connect.slip2go.com', async () => {
  const v = await verifySlip(QR, { SLIP_PROVIDER: 'slip2go' }, fakeFetch([]));
  assert.equal(v.code, 'no_config');
  const f = fakeFetch([['POST', /^https:\/\/connect\.slip2go\.com\/api\/verify-slip\/qr-code\/info$/, () => ({ json: { code: '200000', data: DATA } })]]);
  const ok = await verifySlip(QR, { SLIP_PROVIDER: 'slip2go', SLIP2GO_SECRET: 's' }, f);
  assert.equal(ok.ok, true);
});

test('request shape: URL, body, auth header modes', async () => {
  const f = fakeFetch(route({ code: '200000', data: DATA }));
  await verifySlip(QR, S2G, f);
  const c = f.calls[0];
  assert.equal(c.url, 'https://s2g.example/api/verify-slip/qr-code/info');
  assert.deepEqual(JSON.parse(c.body), { payload: { qrCode: QR } });
  assert.equal(c.headers.authorization, 'Bearer s');
  const f2 = fakeFetch(route({ code: '200000', data: DATA }));
  await verifySlip(QR, { ...S2G, SLIP2GO_AUTH_MODE: 'raw' }, f2);
  assert.equal(f2.calls[0].headers.authorization, 's');
});

test('regression: slipok and easyslip mapping unchanged', async () => {
  const ok = fakeFetch([['POST', /api\.slipok\.com/, () => ({ json: { success: true, data: { transRef: 'R', amount: 100, sender: { displayName: 'A' },
    sendingBank: '004', receiver: { name: 'B', account: { value: '123' } }, transDate: '20270101', transTime: '10:00:00' } } })]]);
  const v = await verifySlip(QR, { SLIP_PROVIDER: 'slipok', SLIPOK_BRANCH_ID: 'b', SLIPOK_API_KEY: 'k' }, ok);
  assert.equal(v.slip.amount, 100); assert.equal(v.slip.transAt, '2027-01-01T10:00:00+07:00');
  const bad = fakeFetch([['POST', /api\.slipok\.com/, () => ({ json: { success: false, code: '1007' } })]]);
  assert.equal((await verifySlip(QR, { SLIP_PROVIDER: 'slipok' }, bad)).fake, true);
  const es = fakeFetch([['GET', /api\.easyslip\.com/, () => ({ json: { data: { transRef: 'R', amount: { amount: 50 },
    sender: { bank: { id: '004' }, account: { name: { th: 'A' } } }, receiver: { account: { name: { th: 'B' }, bank: { account: '999' } } }, date: '2027-01-01T00:00:00Z' } } })]]);
  const ev = await verifySlip(QR, { SLIP_PROVIDER: 'easyslip', EASYSLIP_API_KEY: 'k' }, es);
  assert.equal(ev.slip.amount, 50);
  const nf = fakeFetch([['GET', /api\.easyslip\.com/, () => ({ status: 404, json: { message: 'slip_not_found' } })]]);
  assert.equal((await verifySlip(QR, { SLIP_PROVIDER: 'easyslip' }, nf)).fake, true);
});

test('TrueMoney-style / non-slip QR is skipped silently (no API call, no reply)', async () => {
  const f = fakeFetch(slipFlowRoutes([]));
  const req = await signedBody(baseEnv.LINE_CHANNEL_SECRET, imageEvent());
  const out = await handleWebhook(req, { ...baseEnv, ...S2G }, { fetchFn: f, decodeQr: () => 'some-other-qr-text', now: Date.now() });
  assert.deepEqual(out.results, ['skip:not-slip-qr']);
  assert.ok(!f.calls.some(c => /slip2go|firestore|reply/.test(c.url)));
});
