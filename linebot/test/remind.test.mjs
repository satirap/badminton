import test from 'node:test';
import assert from 'node:assert/strict';
import { stageDue, unpaidPlayers, pickSessions, pendingNames, planReminders, remindConfig, bkkMs,
  groupText, adminText, handleRemindRequest, runReminders } from '../lib/remind.js';
import { fakeFetch, baseEnv } from './helpers.mjs';

// ชื่อทั้งหมดเป็นชื่อสมมุติ
const NOW = bkkMs('2027-01-04', '15:10');              // หลัง g1 (15:00) 10 นาที
const ENV = { ...baseEnv, REMIND_SECRET: 'sec', LINE_GROUP_ID: 'Gtest', ADMIN_LINE_USER_ID: 'Uadmin', REMIND_STAGES: 'g1,g2,admin' };
const P = (name, x = {}) => ({ id: 'p' + name, name, cash: false, transfer: false, ...x });
const SESS = (over = {}) => ({ date: '2027-01-04', dateDisplay: '4 มกราคม 2570', perPerson: 120, playEnd: '13:00', playStart: '11:00',
  players: [P('ฟ้าใส'), P('ปลาทู', { cash: true }), P('โอ๊ต'), P('เอกชัย', { transfer: true }), P('  ')], ...over });
const fsDoc = (id, fields) => ({ document: { name: `projects/test-proj/databases/(default)/documents/x/${id}`, fields } });
const sv = s => ({ stringValue: s }), iv = n => ({ integerValue: String(n) });
const sessionDoc = (id, s) => fsDoc(id, {
  date: sv(s.date), dateDisplay: sv(s.dateDisplay), perPerson: iv(s.perPerson), playEnd: sv(s.playEnd), playStart: sv(s.playStart),
  players: { arrayValue: { values: s.players.map(p => ({ mapValue: { fields: { id: sv(p.id), name: sv(p.name),
    cash: { booleanValue: p.cash }, transfer: { booleanValue: p.transfer } } } })) } },
});
const FIREBASE = /firestore\.googleapis\.com/;

function routes({ sessions = [sessionDoc('S1', SESS())], slips = [], posted = [], claim = 200, quota = { type: 'none' }, members = 30 } = {}){
  return [
    ['POST', /documents:runQuery/, req => {
      const q = JSON.parse(req.body).structuredQuery;
      return { json: q.from[0].collectionId === 'payment_sessions' ? sessions : slips };
    }],
    ['GET', /slip_aliases/, () => ({ status: 404 })],
    ['POST', /slip_reminders\?documentId=/, req => { posted.push({ op: 'claim', url: req.url }); return { status: claim, json: {} }; }],
    ['PATCH', /slip_reminders\//, req => { posted.push({ op: 'patch', url: req.url, body: JSON.parse(req.body) }); return { json: {} }; }],
    ['GET', /bot\/message\/quota$/, () => ({ json: quota })],
    ['GET', /bot\/message\/quota\/consumption/, () => ({ json: { totalUsage: 10 } })],
    ['GET', /group\/Gtest\/members\/count/, () => ({ json: { count: members } })],
    ['POST', /bot\/message\/push/, req => { const b = JSON.parse(req.body); posted.push({ op: 'push', to: b.to, text: b.messages[0].text }); return { json: {} }; }],
  ];
}

test('stageDue: g1/g2/admin and fallback to REMIND_DEFAULT_END', () => {
  const cfg = remindConfig({ REMIND_STAGES: 'g1,g2,admin' });
  const d = stageDue(SESS(), cfg);
  assert.equal(d.g1, bkkMs('2027-01-04', '15:00'));
  assert.equal(d.g2, bkkMs('2027-01-05', '09:00'));
  assert.equal(d.admin, bkkMs('2027-01-05', '12:00'));
  const d2 = stageDue(SESS({ playEnd: '', playStart: '' }), cfg);
  assert.equal(d2.g1, bkkMs('2027-01-04', '22:00') + 120 * 60000);   // 22:00 + 120 min
  const d3 = stageDue(SESS({ playEnd: '' }), remindConfig({ REMIND_DEFAULT_END: '20:30' }));
  assert.equal(d3.g1, bkkMs('2027-01-04', '22:30'));
  const over = stageDue(SESS({ playStart: '22:00', playEnd: '00:30' }), cfg);        // ข้ามเที่ยงคืน
  assert.equal(over.g1, bkkMs('2027-01-05', '00:30') + 120 * 60000);
});

test('config defaults: stages g1,admin · default end 22:00 · bad HH:MM falls back', () => {
  const c = remindConfig({});
  assert.deepEqual([...c.stages].sort(), ['admin', 'g1']);
  assert.equal(c.playEnd, '22:00');
  const w = console.warn; let warned = 0; console.warn = () => { warned++; };
  assert.equal(remindConfig({ REMIND_DEFAULT_END: '99:99' }).playEnd, '22:00');
  console.warn = w; assert.equal(warned, 1);
  assert.equal(remindConfig({ REMIND_MORNING_AT: '10:00', REMIND_ADMIN_AT: '08:00' }).adminAt, '10:00');
});

test('unpaidPlayers excludes cash, transfer and blank names', () => {
  assert.deepEqual(unpaidPlayers(SESS()).map(p => p.name), ['ฟ้าใส', 'โอ๊ต']);
});

test('pickSessions keeps one doc per date (most players, then latest updatedAt), drops empty', () => {
  const mk = (id, n, t) => ({ id, data: { date: '2027-01-04', players: Array.from({ length: n }, (_, i) => P('x' + i)), updatedAt: new Date(t) } });
  const out = pickSessions([mk('a', 2, 1), mk('b', 5, 1), mk('c', 5, 9), mk('e', 0, 99), { id: 'z', data: { date: '2027-01-03', players: [P('q')] } }]);
  assert.deepEqual(out.map(s => s.id), ['z', 'c']);
});

test('pendingNames: unpaid player with a pending slip alias is excluded from the plan', () => {
  const slips = [{ senderName: 'นางสาว ทดสอบ ใจดี', sendingBank: '004', lineUserId: 'U1', lineName: '' }];
  const alias = new Map([['n_004_นางสาวทดสอบใจดี', ['โอ๊ต']]]);
  const pend = pendingNames(slips, alias);
  const sessions = pickSessions([{ id: 'S1', data: SESS() }]);
  const cfg = remindConfig(ENV);
  const items = planReminders({ sessions, pending: pend, now: NOW, cfg });
  assert.deepEqual(items.find(i => i.stage === 'g1').names, ['ฟ้าใส']);
});

test('stage timing: before due -> none · inside window -> g1 · after LATE_MAX -> skipped', () => {
  const sessions = pickSessions([{ id: 'S1', data: SESS() }]);
  const cfg = remindConfig({ ...ENV, REMIND_STAGES: 'g1' });
  const plan = now => planReminders({ sessions, pending: new Set(), now, cfg }).map(i => i.stage);
  assert.deepEqual(plan(bkkMs('2027-01-04', '14:59')), []);
  assert.deepEqual(plan(bkkMs('2027-01-04', '15:00')), ['g1']);
  assert.deepEqual(plan(bkkMs('2027-01-04', '20:59')), ['g1']);
  assert.deepEqual(plan(bkkMs('2027-01-04', '21:00')), []);
});

test('missing LINE_GROUP_ID / ADMIN_LINE_USER_ID skips those stages', () => {
  const sessions = pickSessions([{ id: 'S1', data: SESS() }]);
  const now = bkkMs('2027-01-05', '12:05');
  const stages = e => planReminders({ sessions, pending: new Set(), now, cfg: remindConfig({ REMIND_STAGES: 'g1,g2,admin', ...e }) }).map(i => i.stage);
  assert.deepEqual(stages({ ADMIN_LINE_USER_ID: 'U' }), ['admin']);
  assert.deepEqual(stages({ LINE_GROUP_ID: 'G' }), ['g2']);
});

test('dry run (env or ?dry=1): zero writes / LINE calls; names in console only, not in response', async () => {
  for(const mode of ['env', 'query']){
    const posted = [], f = fakeFetch(routes({ posted }));
    const logs = []; const orig = console.log; console.log = (...a) => logs.push(a.join(' '));
    let out;
    try{
      out = await handleRemindRequest({ secret: 'sec', dry: mode === 'query' }, { ...ENV, ...(mode === 'env' ? { REMIND_DRY_RUN: '1' } : {}) }, { fetchFn: f, now: NOW });
    }finally{ console.log = orig; }
    assert.equal(out.status, 200);
    assert.equal(out.body.dryRun, true);
    assert.deepEqual(out.body.sent.map(s => s.result), ['dry']);
    assert.equal(posted.length, 0);
    assert.ok(!f.calls.some(c => c.method === 'PATCH' || /bot\/message/.test(c.url) || (c.method === 'POST' && /documentId/.test(c.url))));
    assert.ok(logs.some(l => l.includes('ฟ้าใส') && l.includes('โอ๊ต')), 'names logged for Vercel');
    assert.ok(!JSON.stringify(out.body).includes('ฟ้าใส'));
  }
});

test('claim returns 409 -> no push', async () => {
  const posted = [], f = fakeFetch(routes({ posted, claim: 409 }));
  const out = await runReminders({ ...ENV, REMIND_STAGES: 'g1' }, { fetchFn: f, now: NOW });
  assert.equal(out.sent[0].result, 'exists');
  assert.ok(!posted.some(p => p.op === 'push'));
});

test('push success: claim created then PATCH result=sent with updateMask result+sentAt', async () => {
  const posted = [], f = fakeFetch(routes({ posted }));
  const out = await runReminders({ ...ENV, REMIND_STAGES: 'g1' }, { fetchFn: f, now: NOW });
  assert.equal(out.sent[0].result, 'sent');
  assert.deepEqual(posted.map(p => p.op), ['claim', 'push', 'patch']);
  const patch = posted.find(p => p.op === 'patch');
  assert.match(patch.url, /updateMask\.fieldPaths=result&updateMask\.fieldPaths=sentAt/);
  assert.equal(patch.body.fields.result.stringValue, 'sent');
  assert.ok(patch.body.fields.sentAt.timestampValue);
  assert.equal(posted.find(p => p.op === 'push').to, 'Gtest');
  // อ่านอย่างเดียวกับ payment_sessions: ไม่มี write ไป collection อื่น
  assert.ok(!f.calls.some(c => ['PATCH', 'POST', 'DELETE', 'PUT'].includes(c.method) && FIREBASE.test(c.url) &&
    !/runQuery|slip_reminders/.test(c.url)));
});

test('quota left < group size: no group push, admin push with forward text, result fallback-admin', async () => {
  const posted = [], f = fakeFetch(routes({ posted, quota: { type: 'limited', value: 30 }, members: 30 }));   // เหลือ 20 < 30
  const out = await runReminders({ ...ENV, REMIND_STAGES: 'g1' }, { fetchFn: f, now: NOW });
  assert.equal(out.sent[0].result, 'fallback-admin');
  const pushes = posted.filter(p => p.op === 'push');
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].to, 'Uadmin');
  assert.match(pushes[0].text, /คัดลอกข้อความนี้ไปส่งเอง/);
  assert.match(pushes[0].text, /ค่าตีคนละ 120 บาท/);
  assert.equal(posted.find(p => p.op === 'patch').body.fields.result.stringValue, 'fallback-admin');
});

test('texts: group has names + per-head fee only (no totals); admin has the total', () => {
  const item = { stage: 'g1', dateDisplay: '4 มกราคม 2570', per: 120, names: ['ฟ้าใส', 'โอ๊ต'] };
  const g = groupText(item);
  assert.ok(g.includes('ฟ้าใส') && g.includes('โอ๊ต') && g.includes('คนละ 120 บาท'));
  assert.ok(!g.includes('240'), 'no total in group text');
  assert.ok(!/\b240\b/.test(groupText({ ...item, stage: 'g2' })));
  const a = adminText(item, 3);
  assert.ok(a.includes('รวม 240 บาท') && a.includes('สลิปรอตรวจในแอป 3 ใบ'));
  const many = { ...item, names: Array.from({ length: 35 }, (_, i) => 'ชื่อ' + i) };
  assert.match(groupText(many), /…และอีก 5 คน/);
  assert.ok(!groupText({ ...item, per: 0 }).includes('คนละ'));
});

test('handleRemindRequest: no REMIND_SECRET -> 503 · wrong secret -> 401 · body has no names', async () => {
  const f = fakeFetch(routes());
  assert.equal((await handleRemindRequest({ secret: 'x' }, { ...ENV, REMIND_SECRET: '' }, { fetchFn: f, now: NOW })).status, 503);
  assert.equal((await handleRemindRequest({ secret: 'wrong' }, ENV, { fetchFn: f, now: NOW })).status, 401);
  assert.equal(f.calls.length, 0);
  const out = await handleRemindRequest({ secret: 'sec', dry: true }, ENV, { fetchFn: fakeFetch(routes()), now: NOW });
  const body = JSON.stringify(out.body);
  for(const n of ['ฟ้าใส', 'โอ๊ต', 'ปลาทู', 'เอกชัย']) assert.ok(!body.includes(n));
  assert.ok(!/120|240/.test(body.replace(/"date":"[^"]*"/g, '')), 'no amounts');
});

test('Firestore failure -> 500 failed, no detail leaked', async () => {
  const f = fakeFetch([['POST', /runQuery/, () => ({ status: 500, text: 'secret detail ฟ้าใส' })]]);
  const out = await handleRemindRequest({ secret: 'sec' }, ENV, { fetchFn: f, now: NOW });
  assert.equal(out.status, 500);
  assert.ok(!JSON.stringify(out.body).includes('ฟ้าใส'));
});
