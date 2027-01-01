// รอบแก้ไขสุดท้ายก่อนปล่อย 5.6.0 — ชื่อสมมุติทั้งหมด · network ปลอมทั้งหมด
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { handleWebhook, maskSenderName, slipKeys } from '../lib/core.js';
import { getAccessToken, _resetAuthCache } from '../lib/gauth.js';
import { stageDue, planReminders, remindConfig, reminderGroups, groupText, handleRemindRequest, bkkMs, inQuiet } from '../lib/remind.js';
import remindApi from '../api/remind.js';
import { fakeFetch, signedBody, makeQr, makeSaJson, baseEnv, imageEvent, slipFlowRoutes } from './helpers.mjs';

const QR = makeQr();
const S2G = { SLIP_PROVIDER: 'slip2go', SLIP2GO_SECRET: 's' };
const DATA = { transRef: 'TESTREF1234567890AB', amount: 120, sender: { bank: { id: '004' }, account: { name: { th: 'นางสาว ทดสอบ ใจดี' } } }, receiver: { account: {} } };
const s2g = [['POST', /connect\.slip2go\.com/, () => ({ json: { code: '200000', data: DATA } })]];
const run = async (env, f, event = imageEvent()) => handleWebhook(await signedBody(baseEnv.LINE_CHANNEL_SECRET, event),
  { ...baseEnv, ...S2G, ...env }, { fetchFn: f, decodeQr: () => QR, now: Date.now() });
const quiet = async fn => { const o = [console.error, console.log]; console.error = console.log = () => {}; try{ return await fn(); }finally{ [console.error, console.log] = o; } };

/* ── S1: ชื่อเต็มจากธนาคารไม่ลง Firestore ตอนใช้ apiKey สาธารณะ ── */
test('S1 maskSenderName: first name + first letter of surname + "."', () => {
  const m = maskSenderName;
  assert.equal(m('สมชาย ใจดี'), 'สมชาย ใ.');
  assert.equal(m('นางสาว ทดสอบ ใจดี'), 'ทดสอบ ใ.');
  assert.equal(m('นายสมชาย ใจดี'), 'สมชาย ใ.');
  assert.equal(m('น.ส. ทดสอบ ใจดี'), 'ทดสอบ ใ.');
  assert.equal(m('Anna Maria Smith'), 'Anna S.');
  assert.equal(m('Mr. John Doe'), 'John D.');
  assert.equal(m('สมหมาย'), 'สมหมาย');
  assert.equal(m(''), '');
  assert.equal(m(undefined), '');
  for(const n of ['สมชาย ใจดี', 'นางสาว ทดสอบ ใจดี', 'Anna Maria Smith']) assert.ok(!m(n).includes('จดี') && !m(n).includes('Maria') && !m(n).includes('mith'));
});

test('S1 no service account: senderName stored and echoed masked; nothing extra logged', async () => {
  _resetAuthCache();
  const state = {}, f = fakeFetch(slipFlowRoutes(s2g, state));
  const logs = [];
  const oLog = console.log, oErr = console.error; console.log = (...a) => logs.push(a.join(' ')); console.error = (...a) => logs.push(a.join(' '));
  try{ await run({}, f); }finally{ console.log = oLog; console.error = oErr; }
  assert.equal(state.created.fields.senderName.stringValue, 'ทดสอบ ใ.');
  assert.ok(!JSON.stringify(state.created).includes('ใจดี'), 'full surname nowhere in the stored doc');
  assert.equal(state.replies[0], '✅ รับสลิป 120 บาท');
  assert.ok(!logs.join('\n').includes('ใจดี'));
});

test('S1 with service account: full name stored as before', async () => {
  _resetAuthCache();
  const { json } = await makeSaJson();
  const state = {};
  const f = fakeFetch([...slipFlowRoutes(s2g, state), ['POST', /oauth2\.googleapis\.com\/token/, () => ({ json: { access_token: 't', expires_in: 3600 } })]]);
  await quiet(() => run({ GOOGLE_SERVICE_ACCOUNT_JSON: json }, f));
  assert.equal(state.created.fields.senderName.stringValue, 'นางสาว ทดสอบ ใจดี');
});

for(const [label, withSa, flag, expected] of [
  ['B1 service account + SLIP_MASK_NAMES=1 -> masked', true, '1', 'ทดสอบ ใ.'],
  ['B2 service account, no flag -> full name', true, undefined, 'นางสาว ทดสอบ ใจดี'],
  ['B3 no service account, SLIP_MASK_NAMES=0 -> still masked', false, '0', 'ทดสอบ ใ.'],
]){
  test(label, async () => {
    _resetAuthCache();
    const env = {};
    if(withSa) env.GOOGLE_SERVICE_ACCOUNT_JSON = (await makeSaJson()).json;
    if(flag !== undefined) env.SLIP_MASK_NAMES = flag;
    const state = {};
    const f = fakeFetch([...slipFlowRoutes(s2g, state), ['POST', /oauth2\.googleapis\.com\/token/, () => ({ json: { access_token: 't', expires_in: 3600 } })]]);
    await quiet(() => run(env, f));
    assert.equal(state.created.fields.senderName.stringValue, expected);
    assert.equal(state.replies[0], '✅ รับสลิป 120 บาท');   // ชื่อจากธนาคารไม่ออกในกลุ่ม
  });
}

test('S1 alias key is built from the masked form and stays stable (learning + matching keep working)', () => {
  const masked = maskSenderName('นางสาว ทดสอบ ใจดี');
  const k1 = slipKeys({ senderName: masked, sendingBank: '004', lineUserId: 'Utest' });
  const k2 = slipKeys({ senderName: maskSenderName('น.ส. ทดสอบ ใจงาม'), sendingBank: '004', lineUserId: 'Utest' });
  assert.equal(k1.n, 'n_004_ทดสอบใ');
  assert.equal(k1.n, k2.n);                      // ชื่อเดียวกันจากสลิปต่างใบได้ key เดียวกัน
  assert.equal(k1.u, 'u_Utest');
});

/* ── S5: rules ปิดไม่ให้ bot เขียน → ไม่เงียบ ── */
test('S5 Firestore 403: member gets an error reply, log [fs] DENIED, still HTTP 200', async () => {
  _resetAuthCache();
  const state = {};
  const f = fakeFetch([['GET', /firestore\.googleapis\.com\/.*slip_payments\/TESTREF/, () => ({ status: 403 })], ...slipFlowRoutes(s2g, state)]);
  const errs = [];
  const o = console.error; console.error = (...a) => errs.push(a.join(' '));
  let out;
  try{ out = await run({}, f); }finally{ console.error = o; }
  assert.equal(out.status, 200);
  assert.deepEqual(state.replies, ['🧾 ระบบบันทึกสลิปขัดข้อง แอดมินจะตรวจให้']);
  assert.ok(errs.some(e => e.includes('[fs] DENIED')));
  assert.equal(state.created, undefined);
});

/* ── S7: ไม่ตั้ง LINE_GROUP_ID = ไม่รับสลิปจากกลุ่มไหน · join ยังตอบ Group ID ── */
test('S7 LINE_GROUP_ID unset: slips from any group are ignored; join reply still prints the group id', async () => {
  const state = {}, f = fakeFetch(slipFlowRoutes(s2g, state));
  const out = await run({ LINE_GROUP_ID: '' }, f);
  assert.deepEqual(out.results, ['skip']);
  assert.equal(f.calls.length, 0);
  const f2 = fakeFetch(slipFlowRoutes(s2g, state));
  const join = { events: [{ type: 'join', replyToken: 'rt9', source: { type: 'group', groupId: 'Gnew' } }] };
  const out2 = await run({ LINE_GROUP_ID: '' }, f2, join);
  assert.deepEqual(out2.results, ['join']);
  assert.match(state.replies[0], /Gnew/);
});

test('S7 other group still ignored when LINE_GROUP_ID is set', async () => {
  const f = fakeFetch(slipFlowRoutes(s2g, {}));
  assert.deepEqual((await run({ LINE_GROUP_ID: 'Gother' }, f)).results, ['skip']);
});

/* ── S8: /api/remind ── */
const LONG = 'x'.repeat(40);
const emptyDeps = { fetchFn: fakeFetch([['POST', /runQuery/, () => ({ json: [] })]]), now: bkkMs('2027-01-04', '15:10') };
test('S8 secret shorter than 32 chars is refused even when it matches; long secret compares by digest', async () => {
  assert.equal((await handleRemindRequest({ secret: 'short' }, { ...baseEnv, REMIND_SECRET: 'short' }, emptyDeps)).status, 401);
  assert.equal((await handleRemindRequest({ secret: 'y'.repeat(31) }, { ...baseEnv, REMIND_SECRET: 'y'.repeat(31) }, emptyDeps)).status, 401);
  assert.equal((await handleRemindRequest({ secret: LONG }, { ...baseEnv, REMIND_SECRET: LONG }, emptyDeps)).status, 200);
  assert.equal((await handleRemindRequest({ secret: LONG + 'z' }, { ...baseEnv, REMIND_SECRET: LONG }, emptyDeps)).status, 401);
  assert.equal((await handleRemindRequest({ secret: 'x'.repeat(39) + 'q' }, { ...baseEnv, REMIND_SECRET: LONG }, emptyDeps)).status, 401);
  assert.equal((await handleRemindRequest({ secret: '' }, { ...baseEnv, REMIND_SECRET: LONG }, emptyDeps)).status, 401);
});

test('S8 non-POST answers 404 (no hint that the endpoint exists)', async () => {
  for(const method of ['GET', 'HEAD', 'PUT', 'DELETE']){
    const r = await remindApi.fetch(new Request('https://x.example/api/remind', { method }));
    assert.equal(r.status, 404, method);
  }
});

/* ── S10: ข้อความ error ของ service account ไม่มีชิ้นส่วนของ key ── */
test('S10 bad GOOGLE_SERVICE_ACCOUNT_JSON: fixed error, no key material', async () => {
  const bad = ['{"private_key":"-----BEGIN PRIVATE KEY-----MIIEvQIBADANSECRETFRAGMENT', 'bm90LWpzb24tU0VDUkVURlJBR01FTlQ=',
    JSON.stringify({ client_email: 'a@b', private_key: '-----BEGIN PRIVATE KEY-----\nSECRETFRAGMENT\n-----END PRIVATE KEY-----' }), '%%%SECRETFRAGMENT'];
  for(const raw of bad){
    _resetAuthCache();
    await assert.rejects(() => getAccessToken({ GOOGLE_SERVICE_ACCOUNT_JSON: raw }, fakeFetch([]), Date.now()),
      e => { assert.equal(e.message, 'bad GOOGLE_SERVICE_ACCOUNT_JSON'); assert.ok(!/SECRETFRAGMENT|MIIE/.test(e.message + (e.stack || ''))); return true; });
  }
});

/* ── S9: workflow ── */
test('S9 workflow: REMIND_URL is a secret, output is status + counts only', () => {
  const y = fs.readFileSync(new URL('../../.github/workflows/remind.yml', import.meta.url), 'utf8');
  assert.match(y, /secrets\.REMIND_URL/);
  assert.doesNotMatch(y, /vars\.REMIND_URL/);
  assert.doesNotMatch(y, /curl -fsS/);                       // ไม่พิมพ์ body ของ response
  assert.match(y, /-w '%\{http_code\}'/);
  assert.match(y, /jq -r/);
});

/* ── U3: ช่วงเงียบ 22:00-08:00 ครอบทุก push เข้ากลุ่ม ── */
const SESSION = over => ({ id: 'S', date: '2027-01-04', dateDisplay: '4 มกราคม 2570', perPerson: 120, playStart: '20:00', playEnd: '22:00', multi: false,
  players: [{ id: 'a', name: 'ฟ้าใส', cash: false, transfer: false }], ...over });
const bk = ms => new Date(ms + 7 * 3600e3).toISOString().slice(0, 16);

test('U3 with an end time 22:00: g1 is deferred to 08:00 (was 00:00)', () => {
  const cfg = remindConfig({});
  assert.equal(bk(stageDue(SESSION(), cfg).g1), '2027-01-05T08:00');
  assert.equal(bk(stageDue(SESSION({ playEnd: '23:30' }), cfg).g1), '2027-01-05T08:00');
  assert.equal(bk(stageDue(SESSION({ playStart: '11:00', playEnd: '13:00' }), cfg).g1), '2027-01-04T15:00');
  assert.equal(bk(stageDue(SESSION(), remindConfig({ REMIND_MORNING_AT: '06:30' })).g2), '2027-01-05T08:00');
});

test('U3 planReminders: no group push at 00:10 or 23:00; the deferred g1 goes out at 08:10; admin DM is not deferred', () => {
  const cfg = remindConfig({ LINE_GROUP_ID: 'G', ADMIN_LINE_USER_ID: 'U', REMIND_STAGES: 'g1,admin' });
  const at = (d, t) => planReminders({ sessions: [SESSION()], pending: new Set(), now: bkkMs(d, t), cfg }).map(i => i.stage);
  assert.deepEqual(at('2027-01-05', '00:10'), []);
  assert.deepEqual(at('2027-01-04', '23:00'), []);
  assert.deepEqual(at('2027-01-05', '08:10'), ['g1']);
  assert.deepEqual(at('2027-01-05', '12:10'), ['g1', 'admin']);   // g1 ยังอยู่ในหน้าต่าง 6 ชม. หลัง 08:00
  // g1 ครบกำหนด 21:58 แต่ cron มาถึงตอน 22:07 → ไม่ส่งตอนนั้น แต่ยังส่งได้หลัง 08:00 (หน้าต่างเลื่อนตามช่วงเงียบ)
  const late = SESSION({ playStart: '18:00', playEnd: '19:58' });
  assert.equal(bk(stageDue(late, cfg).g1), '2027-01-04T21:58');
  assert.deepEqual(planReminders({ sessions: [late], pending: new Set(), now: bkkMs('2027-01-04', '22:07'), cfg }).map(i => i.stage), []);
  assert.deepEqual(planReminders({ sessions: [late], pending: new Set(), now: bkkMs('2027-01-05', '08:05'), cfg }).map(i => i.stage), ['g1']);
  assert.ok(inQuiet(bkkMs('2027-01-05', '07:59')) && !inQuiet(bkkMs('2027-01-05', '08:00')));
});

/* ── QA #4 + U4: เลือกเพื่อนตามตัวบุคคล ไม่ใช่ตามชื่อ · ข้อความบอกยอดที่ค้างชัด ── */
test('QA4 payer and friend with the same name: friend is listed by identity, amount is what is owed', () => {
  const payer = { id: 'p1', name: 'ปุ้ย', cash: false, transfer: true }, friend = { id: 'p2', name: 'ปุ้ย', payerId: 'p1', cash: false, transfer: false };
  const [g] = reminderGroups({ perPerson: 120, players: [payer, friend] });
  assert.deepEqual(g.friends, ['ปุ้ย']);
  assert.equal(g.payerPaid, true);
  const text = groupText({ stage: 'g1', dateDisplay: 'x', per: 120, groups: [g], count: 1 });
  assert.ok(text.includes('• ปุ้ย (ปุ้ยดูแล) ค้าง 120 บาท'), text);        // เดิมอ่านเป็น "• ปุ้ย" เฉย ๆ เหมือนผู้จ่ายที่ยังค้าง
});
