// ช่วงเก็บเงิน (5.8.0): bot อ่านสลิปเฉพาะตอนมีรอบ collect == 'on' · ชื่อ/บัญชีสมมุติทั้งหมด
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleWebhook, receiverMatches } from '../lib/core.js';
import { _resetAuthCache } from '../lib/gauth.js';
import { fakeFetch, signedBody, makeQr, makeSaJson, baseEnv, imageEvent, slipFlowRoutes } from './helpers.mjs';

const QR = makeQr();
const SA = await makeSaJson();
const ENV = { ...baseEnv, SLIP_PROVIDER: 'slip2go', SLIP2GO_SECRET: 's', SLIP2GO_BASE_URL: 'https://s2g.example',
  RECEIVER_MATCH: 'ผู้รับก๊วน,1234', GOOGLE_SERVICE_ACCOUNT_JSON: SA.json };
const data = receiver => ({ transRef: 'TESTREF1234567890AB', amount: 120, dateTime: '2027-01-04T08:00:00.000Z',
  sender: { bank: { id: '004' }, account: { name: { th: 'นางสาว ทดสอบ ใจดี' } } }, receiver });
const OURS = { account: { name: { th: 'น.ส. ผู้รับก๊วน' }, bank: { account: 'xxx-x-x1234-x' } } };
const OTHER = { account: { name: { th: 'ร้าน คนอื่น' }, bank: { account: 'xxx-x-x9999-x' } } };

/** sessions = รอบใน cloud ({collect}) · ผลของ runQuery กรองตาม filter จริงที่ bot ส่ง */
async function run({ sessions = [], receiver = OURS, env = ENV, queryStatus = 200, verify } = {}){
  _resetAuthCache();
  const state = {};
  const f = fakeFetch(slipFlowRoutes([
    ['POST', /oauth2\.googleapis\.com\/token/, () => ({ json: { access_token: 't', expires_in: 3600 } })],
    ['POST', /documents:runQuery/, req => {
      const q = JSON.parse(req.body).structuredQuery, w = q.where.fieldFilter;
      state.query = q;
      if(queryStatus !== 200) return { status: queryStatus, json: {} };
      const hit = sessions.filter(s => s[w.field.fieldPath] === w.value.stringValue).slice(0, q.limit);
      return { json: hit.map((s, i) => ({ document: { name: `x/payment_sessions/S${i}`, fields: {} } })) };
    }],
    ['POST', /s2g\.example/, () => ({ json: verify || { code: '200000', data: data(receiver) } })],
  ], state));
  const logs = [], orig = [console.log, console.warn];
  console.log = console.warn = (...a) => logs.push(a.join(' '));
  let out;
  try{ out = await handleWebhook(await signedBody(env.LINE_CHANNEL_SECRET, imageEvent()), env, { fetchFn: f, decodeQr: () => QR, now: Date.now() }); }
  finally{ [console.log, console.warn] = orig; }
  const hit = re => f.calls.some(c => re.test(c.url));
  return { result: out.results[0], state, logs, downloaded: hit(/api-data\.line\.me/), verified: hit(/s2g\.example/), replied: hit(/message\/reply/), stored: !!state.created };
}

for(const [name, sessions] of [['no session at all', []], ['only not-started and closed rounds', [{}, { collect: 'done' }]]])
test(`no open collection (${name}): no download, no verify, no store, no reply`, async () => {
  const r = await run({ sessions });
  assert.deepEqual([r.result, r.downloaded, r.verified, r.stored, r.replied], ['skip:not-collecting', false, false, false, false]);
  assert.deepEqual([r.state.query.from[0].collectionId, r.state.query.where.fieldFilter.field.fieldPath, r.state.query.where.fieldFilter.value.stringValue, r.state.query.limit],
    ['payment_sessions', 'collect', 'on', 1]);
});

test('collecting (also after play: status complete) -> stored and answered', async () => {
  const r = await run({ sessions: [{ collect: 'on', status: 'complete' }] });
  assert.deepEqual([r.result, r.stored, r.replied], ['stored', true, true]);
});

test('close then reopen: the same bot stops and starts again', async () => {
  const s = { collect: 'on' };
  assert.equal((await run({ sessions: [s] })).result, 'stored');
  s.collect = 'done';
  assert.equal((await run({ sessions: [s] })).result, 'skip:not-collecting');
  s.collect = 'on';
  assert.equal((await run({ sessions: [s] })).result, 'stored');
});

test('collecting + transfer to another account: silent, stored as other_receiver', async () => {
  const r = await run({ sessions: [{ collect: 'on' }], receiver: OTHER });
  assert.deepEqual([r.result, r.stored, r.replied], ['stored-other-receiver', true, false]);
  assert.deepEqual([r.state.created.fields.status.stringValue, r.state.created.fields.receiverOk.booleanValue], ['other_receiver', false]);
  assert.equal((await run({ sessions: [{ collect: 'on' }] })).state.created.fields.status.stringValue, 'new');
});

test('collecting + receiver cannot be verified (unverified slip / no receiver data) -> stored for the admin', async () => {
  const pending = await run({ sessions: [{ collect: 'on' }], verify: { code: '200404' } });
  assert.deepEqual([pending.result, pending.stored], ['stored-unverified:200404', true]);
  assert.deepEqual(pending.state.created.fields.receiverOk, { nullValue: null });
  const blank = await run({ sessions: [{ collect: 'on' }], receiver: {} });
  assert.deepEqual([blank.result, blank.stored], ['stored', true]);
  assert.deepEqual(blank.state.created.fields.receiverOk, { nullValue: null });
});

test('receiverMatches: null only when nothing can be compared', () => {
  assert.equal(receiverMatches({ receiverName: '', receiverAccount: '' }, 'ก๊วน,1234'), null);
  assert.equal(receiverMatches({ receiverName: '', receiverAccount: 'xxx34' }, '1234'), null);
  assert.equal(receiverMatches({ receiverName: '', receiverAccount: 'xxx9999' }, '1234'), false);
  assert.equal(receiverMatches({ receiverName: 'คนอื่น', receiverAccount: '' }, 'ก๊วน,1234'), false);
  assert.equal(receiverMatches({ receiverName: 'ก๊วน', receiverAccount: '' }, 'ก๊วน'), true);
});

test('state lookup fails (Firestore error) -> slip kept as before, logged "[collect] unknown"; other receiver kept too', async () => {
  for(const receiver of [OURS, OTHER]){
    const r = await run({ queryStatus: 500, receiver });
    assert.equal(r.result, receiver === OURS ? 'stored' : 'stored-wrong-receiver');
    assert.equal(r.stored, true);
    assert.ok(r.logs.some(l => l.includes('[collect] unknown')), r.logs.join('|'));
  }
});

test('no service account -> unknown: no query, stored as before', async () => {
  const r = await run({ env: { ...ENV, GOOGLE_SERVICE_ACCOUNT_JSON: '' } });
  assert.deepEqual([r.result, r.stored, r.state.query], ['stored', true, undefined]);
  assert.ok(r.logs.some(l => l.includes('[collect] unknown')));
});

test('resending a slip already stored as other_receiver stays silent; any other status still answers', async () => {
  for(const [status, replies] of [['other_receiver', 0], ['new', 1]]){
    _resetAuthCache();
    const state = {};
    const f = fakeFetch([['GET', /slip_payments\/TESTREF/, () => ({ json: { fields: { status: { stringValue: status } } } })],
      ...slipFlowRoutes([['POST', /oauth2\.googleapis\.com\/token/, () => ({ json: { access_token: 't', expires_in: 3600 } })],
        ['POST', /documents:runQuery/, () => ({ json: [{ document: { name: 'x/payment_sessions/S0', fields: {} } }] })]], state)]);
    const out = await handleWebhook(await signedBody(ENV.LINE_CHANNEL_SECRET, imageEvent()), ENV, { fetchFn: f, decodeQr: () => QR, now: Date.now() });
    assert.deepEqual([out.results[0], (state.replies || []).length, !!state.created], ['duplicate', replies, false]);
  }
});
