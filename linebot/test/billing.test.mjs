// ยอดต่อคน (หารเท่า/บุฟเฟต์) + เตือนค้างจ่ายที่รู้จัก memberId — ชื่อสมมุติทั้งหมด
import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionBilling, amountOwed } from '../lib/core.js';
import { pickSessions, planReminders, pendingMatchers, reminderGroups, groupText, remindConfig, runReminders, bkkMs } from '../lib/remind.js';
import { fakeFetch, makeSaJson } from './helpers.mjs';

const P = (name, x = {}) => ({ id: 'p_' + name, name, cash: false, transfer: false, ...x });
const cfg = remindConfig({ LINE_GROUP_ID: 'G1', ADMIN_LINE_USER_ID: 'U1' });
const doc = (players, x = {}) => ({ id: 's1', data: { date: '2027-01-04', dateDisplay: '4 ม.ค.', collect: 'on', perPerson: 180, playEnd: '19:00', players, ...x } });
const plan = (players, x = {}, opts = {}) => planReminders({ sessions: pickSessions([doc(players, x)]), now: bkkMs('2027-01-04', '21:01'), cfg,
  ...(opts.matchers ? { matchers: opts.matchers } : { pending: new Set() }) });
const slip = (x = {}) => ({ senderName: 'ทดสอบ ผู้โอน', sendingBank: '004', lineUserId: '', lineName: '', ...x });
const KEY = 'n_004_ทดสอบผู้โอน';
const matchers = (names, ids, x) => pendingMatchers([slip(x)], new Map([[KEY, names]]), new Map([[KEY, ids]]));
const owedNames = items => (items[0] ? items[0].groups.flatMap(g => g.names) : []);

test('B-F amountOwed / sessionBilling units', () => {
  assert.deepEqual(sessionBilling({}), { mode: 'equal' });
  assert.deepEqual(sessionBilling({ billing: { mode: 'equal' } }), { mode: 'equal' });
  assert.deepEqual(sessionBilling({ billing: { mode: 'buffet', price: 180, hours: 3 } }), { mode: 'buffet', price: 180, hours: 3 });
  assert.deepEqual(sessionBilling({ billing: { mode: 'buffet', price: 0 } }), { mode: 'equal' });
  assert.deepEqual(sessionBilling(null), { mode: 'equal' });
  assert.equal(amountOwed({ perPerson: 120 }, {}), 120);
  assert.equal(amountOwed({ perPerson: 120, billing: { mode: 'buffet', price: 180 } }, {}), 180);
  assert.equal(amountOwed(null, {}), 0);
  assert.equal(amountOwed({ perPerson: 120 }, null), 0);
});

test('RM1 a namesake of another member is still reminded', () => {
  const items = plan([P('ฟ้าใส', { memberId: 'M2' }), P('ปลาทู')], {}, { matchers: matchers(['ฟ้าใส'], ['M1']) });
  assert.deepEqual(owedNames(items), ['ฟ้าใส', 'ปลาทู']);
});

test('RM2 a member id hit suppresses the reminder even when the name differs; no ids = name match as before', () => {
  assert.deepEqual(owedNames(plan([P('ชื่อใหม่', { memberId: 'M1' }), P('ปลาทู')], {}, { matchers: matchers(['ฟ้าใส'], ['M1']) })), ['ปลาทู']);
  assert.deepEqual(owedNames(plan([P('ฟ้าใส'), P('ปลาทู')], {}, { matchers: matchers(['ฟ้าใส'], []) })), ['ปลาทู']);
  assert.deepEqual(owedNames(plan([P('ฟ้าใส', { memberId: 'M2' }), P('ปลาทู')], {}, { matchers: matchers([], [], { lineName: 'ฟ้าใส' }) })), ['ปลาทู']);
});

test('RM5 buffet session: group amount is the sum of owed; equal session text unchanged', () => {
  const players = [P('เอ'), P('บี', { payerId: 'p_เอ' }), P('ซี', { cash: true })];
  const buffet = plan(players, { billing: { mode: 'buffet', price: 180, hours: 3 } });
  assert.equal(buffet[0].groups[0].amount, 360);
  assert.ok(groupText(buffet[0]).includes('คนละ 180 บาท'));
  assert.equal(groupText(plan(players)[0]),
    '🏸 ขอบคุณที่มาตีรอบ 4 ม.ค. นะ\nยังไม่พบยอดโอนของ:\n• เอ + บี ค้างรวม 360 บาท\nค่าตีคนละ 180 บาท โอนแล้วส่งสลิปในกลุ่มได้เลย 🙏\n(จ่ายสด/ส่งสลิปแล้ว ไม่ต้องทำอะไรเพิ่ม · ถ้าจ่ายแล้ว ขออภัยนะ แจ้งแอดมินได้เลย 🙏)');
  assert.equal(reminderGroups({ perPerson: 120, players })[0].amount, 240);
});

const fsv = v => typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) }
  : Array.isArray(v) ? { arrayValue: { values: v.map(fsv) } } : { mapValue: { fields: fields(v) } };
const fields = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fsv(v)]));

test('RM4 runReminders uses alias memberIds, never touches ledger/members/app_settings, response has counts only', async () => {
  const name = 'projects/demo/databases/(default)/documents/';
  const players = [P('ชื่อใหม่', { memberId: 'M1' }), P('ปลาทู')];
  const fetchFn = fakeFetch([
    ['POST', /:runQuery/, c => {
      const col = JSON.parse(c.body).structuredQuery.from[0].collectionId;
      const data = col === 'payment_sessions' ? doc(players).data : slip({ status: 'new' });
      return { json: [{ document: { name: name + col + '/s1', fields: fields(data) } }] };
    }],
    ['GET', /slip_aliases\//, () => ({ json: { name: name + 'slip_aliases/x', fields: fields({ names: ['ฟ้าใส'], memberIds: ['M1'] }) } })],
    ['POST', /oauth2|token/, () => ({ json: { access_token: 't', expires_in: 3600 } })],
  ]);
  const SA = await makeSaJson();
  const out = await runReminders({ FIREBASE_PROJECT_ID: 'demo', GOOGLE_SERVICE_ACCOUNT_JSON: SA.json, LINE_GROUP_ID: 'G1', ADMIN_LINE_USER_ID: 'U1' },
    { fetchFn, now: bkkMs('2027-01-04', '21:01'), dry: true });
  assert.deepEqual(out.sent.map(s => [s.stage, s.count, s.result]), [['g1', 1, 'dry']]);
  assert.ok(!JSON.stringify(out).includes('ปลาทู'));
  const fsUrls = fetchFn.calls.map(c => String(c.url)).filter(u => u.includes('firestore.googleapis.com'));
  assert.ok(fsUrls.length >= 3);
  assert.deepEqual(fsUrls.filter(u => /\/ledger|\/members|member_roster|app_settings/.test(u)), []);
});
