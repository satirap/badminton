import test from 'node:test';
import assert from 'node:assert/strict';
import { stageDue, unpaidPlayers, pickSessions, pendingNames, planReminders, remindConfig, bkkMs,
  groupText, adminText, handleRemindRequest, runReminders } from '../lib/remind.js';
import { fakeFetch, baseEnv } from './helpers.mjs';

// ชื่อทั้งหมดเป็นชื่อสมมุติ
const NOW = bkkMs('2027-01-04', '15:10');              // หลัง g1 (15:00) 10 นาที
const SEC = 'remind-secret-for-tests-0123456789abcdef';       // ≥ 32 ตัวอักษร
const ENV = { ...baseEnv, REMIND_SECRET: SEC, LINE_GROUP_ID: 'Gtest', ADMIN_LINE_USER_ID: 'Uadmin', REMIND_STAGES: 'g1,g2,admin' };
const P = (name, x = {}) => ({ id: 'p' + name, name, cash: false, transfer: false, ...x });
const SESS = (over = {}) => ({ date: '2027-01-04', dateDisplay: '4 มกราคม 2570', perPerson: 120, playEnd: '13:00', playStart: '11:00',
  players: [P('ฟ้าใส'), P('ปลาทู', { cash: true }), P('โอ๊ต'), P('เอกชัย', { transfer: true }), P('  ')], ...over });
const fsDoc = (id, fields) => ({ document: { name: `projects/test-proj/databases/(default)/documents/x/${id}`, fields } });
const sv = s => ({ stringValue: s }), iv = n => ({ integerValue: String(n) });
const sessionDoc = (id, s) => fsDoc(id, {
  date: sv(s.date), dateDisplay: sv(s.dateDisplay), perPerson: iv(s.perPerson), ...(s.collect === null ? {} : { collect: sv(s.collect || 'on') }), playEnd: sv(s.playEnd), playStart: sv(s.playStart),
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
  assert.equal(d2.g1, bkkMs('2027-01-05', '08:00'));   // 22:00 + 120 min = 00:00 → ช่วงเงียบ เลื่อนเป็น 08:00
  const d3 = stageDue(SESS({ playEnd: '' }), remindConfig({ REMIND_DEFAULT_END: '18:30' }));
  assert.equal(d3.g1, bkkMs('2027-01-04', '20:30'));
  const over = stageDue(SESS({ playStart: '22:00', playEnd: '00:30' }), cfg);        // ข้ามเที่ยงคืน → g1 = 02:30 ตกช่วงเงียบ → 08:00
  assert.equal(over.g1, bkkMs('2027-01-05', '08:00'));
  const over2 = stageDue(SESS({ playStart: '18:00', playEnd: '03:00' }), remindConfig({ REMIND_AFTER_MIN: '600' }));   // ข้ามเที่ยงคืน ไม่เข้าช่วงเงียบ = ตามเวลาจริง
  assert.equal(over2.g1, bkkMs('2027-01-05', '13:00'));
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
  assert.deepEqual(items.find(i => i.stage === 'g1').groups.flatMap(g => g.names), ['ฟ้าใส']);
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
      out = await handleRemindRequest({ secret: SEC, dry: mode === 'query' }, { ...ENV, ...(mode === 'env' ? { REMIND_DRY_RUN: '1' } : {}) }, { fetchFn: f, now: NOW });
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

test('texts: group has names + per-head fee only (no totals for single people); admin has the total', () => {
  const G = n => ({ payer: n, payerPaid: false, names: [n], friends: [], count: 1, amount: 120 });
  const item = { stage: 'g1', dateDisplay: '4 มกราคม 2570', per: 120, groups: [G('ฟ้าใส'), G('โอ๊ต')], count: 2 };
  const g = groupText(item);
  assert.ok(g.includes('ฟ้าใส') && g.includes('โอ๊ต') && g.includes('คนละ 120 บาท'));
  assert.ok(!g.includes('240'), 'no total in group text');
  assert.ok(!/\b240\b/.test(groupText({ ...item, stage: 'g2' })));
  const a = adminText(item, 3);
  assert.ok(a.includes('รวม 240 บาท') && a.includes('สลิปรอตรวจในแอป 3 ใบ'));
  const many = { ...item, groups: Array.from({ length: 35 }, (_, i) => G('ชื่อ' + i)), count: 35 };
  assert.match(groupText(many), /…และอีก 5 คน/);
  assert.ok(!groupText({ ...item, per: 0 }).includes('คนละ'));
});

test('handleRemindRequest: no REMIND_SECRET -> 503 · wrong secret -> 401 · body has no names', async () => {
  const f = fakeFetch(routes());
  assert.equal((await handleRemindRequest({ secret: 'x' }, { ...ENV, REMIND_SECRET: '' }, { fetchFn: f, now: NOW })).status, 503);
  assert.equal((await handleRemindRequest({ secret: 'wrong' }, ENV, { fetchFn: f, now: NOW })).status, 401);
  assert.equal(f.calls.length, 0);
  const out = await handleRemindRequest({ secret: SEC, dry: true }, ENV, { fetchFn: fakeFetch(routes()), now: NOW });
  const body = JSON.stringify(out.body);
  for(const n of ['ฟ้าใส', 'โอ๊ต', 'ปลาทู', 'เอกชัย']) assert.ok(!body.includes(n));
  assert.ok(!/120|240/.test(body.replace(/"date":"[^"]*"/g, '')), 'no amounts');
});

test('Firestore failure -> 500 failed, no detail leaked', async () => {
  const f = fakeFetch([['POST', /runQuery/, () => ({ status: 500, text: 'secret detail ฟ้าใส' })]]);
  const out = await handleRemindRequest({ secret: SEC }, ENV, { fetchFn: f, now: NOW });
  assert.equal(out.status, 500);
  assert.ok(!JSON.stringify(out.body).includes('ฟ้าใส'));
});

const doc = (id, date, players) => sessionDoc(id, { date, dateDisplay: date, perPerson: 120, playEnd: '13:00', playStart: '11:00', players });

/* ════════ Fix round (QA findings) — ชื่อสมมุติทั้งหมด ════════ */
function state0(used = 0){ return { claimed: new Set(), pushes: [], used, failGroup: 0 }; }
function fixRoutes(state){
  return [
    ['POST', /documents:runQuery/, req => ({ json: JSON.parse(req.body).structuredQuery.from[0].collectionId === 'payment_sessions' ? state.sessions : [] })],
    ['POST', /slip_reminders\?documentId=/, req => { const id = decodeURIComponent(req.url.match(/documentId=([^&]+)/)[1]);
      if(state.claimed.has(id)) return { status: 409, json: {} }; state.claimed.add(id); return { json: {} }; }],
    ['PATCH', /slip_reminders\//, () => ({ json: {} })],
    ['GET', /bot\/message\/quota$/, () => ({ json: { type: 'limited', value: 100 } })],
    ['GET', /bot\/message\/quota\/consumption/, () => ({ json: { totalUsage: state.used } })],
    ['GET', /group\/Gtest\/members\/count/, () => ({ json: { count: 30 } })],
    ['POST', /bot\/message\/push/, req => { const b = JSON.parse(req.body);
      if(b.to === 'Gtest' && state.failGroup){ state.failGroup--; return { status: 429, json: {} }; }
      state.pushes.push({ to: b.to, text: b.messages[0].text }); if(b.to === 'Gtest') state.used += 30; return { json: {} }; }],
  ];
}
const grp = st => st.pushes.filter(p => p.to === 'Gtest');

test('FIX1 pendingNames: title first-word (พี่) never suppresses other "พี่ ..." players', () => {
  const pend = pendingNames([{ senderName: 'ก ข', sendingBank: '004', lineUserId: '', lineName: '' }], new Map([['n_004_กข', ['พี่ ปุ้ย', 'พี่']]]));
  const sessions = pickSessions([{ id: 'S', data: { date: '2027-01-04', dateDisplay: 'x', perPerson: 120, playEnd: '13:00', playStart: '11:00',
    players: [P('พี่ หน่อย'), P('พี่ เอ'), P('พี่ ปุ้ย'), P('โอ๊ต')] } }]);
  const items = planReminders({ sessions, pending: pend, now: bkkMs('2027-01-04', '15:10'), cfg: remindConfig(ENV) });
  assert.deepEqual(items[0].groups.flatMap(g => g.names), ['พี่ หน่อย', 'พี่ เอ', 'โอ๊ต']);      // เฉพาะชื่อเต็มที่ตรงเท่านั้นที่ถูกตัด
});

test('FIX7 claim doc is keyed by date+stage: a different doc id for the same date does not resend', async () => {
  const st = state0(); const now = bkkMs('2027-01-04', '15:10');
  st.sessions = [doc('A', '2027-01-04', [P('ฟ้าใส'), P('โอ๊ต')])];
  await runReminders({ ...ENV, REMIND_STAGES: 'g1' }, { fetchFn: fakeFetch(fixRoutes(st)), now });
  st.sessions = [doc('B', '2027-01-04', [P('ฟ้าใส'), P('โอ๊ต'), P('ปลาทู')])];      // doc ใหม่ (id ต่าง) ของวันเดียวกัน
  const out = await runReminders({ ...ENV, REMIND_STAGES: 'g1' }, { fetchFn: fakeFetch(fixRoutes(st)), now: now + 30 * 60000 });
  assert.equal(grp(st).length, 1, 'group reminded once');
  assert.equal(out.sent[0].result, 'exists');
  assert.deepEqual([...st.claimed], ['2027-01-04_g1']);
});

test('FIX7b two docs with players on one date -> group stages skipped, admin DM only', async () => {
  const st = state0(); const now = bkkMs('2027-01-05', '12:10');
  st.sessions = [doc('A', '2027-01-04', [P('ฟ้าใส'), P('โอ๊ต')]), doc('B', '2027-01-04', [P('ฟ้าใส')])];
  const out = await runReminders({ ...ENV, REMIND_STAGES: 'g1,g2,admin' }, { fetchFn: fakeFetch(fixRoutes(st)), now });
  assert.equal(grp(st).length, 0);
  assert.equal(st.pushes.filter(p => p.to === 'Uadmin').length, 1);
  assert.deepEqual(out.sent.map(s => s.stage), ['admin']);
});

test('FIX8 quota is decremented within a run: second group push falls back to the admin', async () => {
  const st = state0(60);                                    // เหลือ 40 · กลุ่ม 30 คน → ส่งกลุ่มได้ 1 ครั้ง
  const now = bkkMs('2027-01-04', '20:10');
  st.sessions = [doc('A', '2027-01-03', [P('ฟ้าใส')]), doc('B', '2027-01-04', [P('โอ๊ต')])];
  const out = await runReminders({ ...ENV, REMIND_STAGES: 'g1', REMIND_LATE_MAX_MIN: '2000' }, { fetchFn: fakeFetch(fixRoutes(st)), now });
  assert.equal(grp(st).length, 1);
  assert.deepEqual(out.sent.map(s => s.result).sort(), ['fallback-admin', 'sent']);
  assert.match(st.pushes.find(p => p.to === 'Uadmin').text, /คัดลอกข้อความนี้ไปส่งเอง/);
});

test('FIX8b LINE 429 on the group push -> owner gets the forward text (result fallback-admin)', async () => {
  const st = state0(); st.failGroup = 1; const now = bkkMs('2027-01-04', '15:10');
  st.sessions = [doc('A', '2027-01-04', [P('ฟ้าใส')])];
  const out = await runReminders({ ...ENV, REMIND_STAGES: 'g1' }, { fetchFn: fakeFetch(fixRoutes(st)), now });
  assert.equal(out.sent[0].result, 'fallback-admin');
  assert.equal(grp(st).length, 0);
  assert.match(st.pushes.find(p => p.to === 'Uadmin').text, /ค่าตีคนละ 120 บาท/);
});

test('FIX9 no play end in the post: group push never falls in 22:00-08:00 Bangkok (deferred to 08:00)', () => {
  const cfg = remindConfig({});
  const bk = ms => new Date(ms + 7 * 3600e3).toISOString().slice(0, 16);
  assert.equal(bk(stageDue({ date: '2027-01-04', playEnd: '', playStart: '' }, cfg).g1), '2027-01-05T08:00');
  assert.equal(bk(stageDue({ date: '2027-01-04', playEnd: '', playStart: '' }, remindConfig({ REMIND_DEFAULT_END: '18:00' })).g1), '2027-01-04T20:00');
  // U3: มี ⏰ ในโพสต์ก็ไม่ push กลางดึก — เลื่อนเป็น 08:00 เหมือนกัน
  assert.equal(bk(stageDue({ date: '2027-01-04', playEnd: '23:00', playStart: '20:00' }, cfg).g1), '2027-01-05T08:00');
  assert.equal(bk(stageDue({ date: '2027-01-04', playEnd: '22:00', playStart: '20:00' }, cfg).g1), '2027-01-05T08:00');
  assert.equal(bk(stageDue({ date: '2027-01-04', playEnd: '13:00', playStart: '11:00' }, cfg).g1), '2027-01-04T15:00');   // ไม่อยู่ช่วงเงียบ = ไม่เลื่อน
});

/* ════════ 5.6.0 — ใครจ่ายให้ใคร ════════ */
import { payRoot, payGroup } from '../lib/core.js';
import { reminderGroups } from '../lib/remind.js';

const PP = (name, x = {}) => ({ id: 'p' + name, name, cash: false, transfer: false, ...x });
const sess56 = players => ({ perPerson: 120, players });

test('56-1 payRoot/payGroup: self / valid payer / missing payer / chain -> self', () => {
  const ps = [PP('ชมพู่'), PP('เพื่อนชมพู่', { payerId: 'pชมพู่' }), PP('หลง', { payerId: 'pไม่มี' }),
    PP('ต่อโซ่', { payerId: 'pเพื่อนชมพู่' }), PP('ฟ้าใส')];
  assert.equal(payRoot(ps, ps[0]), ps[0]);
  assert.equal(payRoot(ps, ps[1]), ps[0]);
  assert.equal(payRoot(ps, ps[2]), ps[2]);            // ผู้จ่ายหาย → จ่ายเอง
  assert.equal(payRoot(ps, ps[3]), ps[3]);            // ผู้จ่ายเองมีผู้จ่าย → ไม่มีโซ่
  assert.deepEqual(payGroup(ps, ps[0]).map(p => p.name), ['ชมพู่', 'เพื่อนชมพู่']);
});

test('56-2 reminderGroups: root+friend / root paid / all paid / old doc', () => {
  const root = PP('ชมพู่'), fr = PP('เพื่อนชมพู่', { payerId: root.id });
  assert.deepEqual(reminderGroups(sess56([root, fr])), [{ payer: 'ชมพู่', payerPaid: false, names: ['ชมพู่', 'เพื่อนชมพู่'], friends: ['เพื่อนชมพู่'], count: 2, amount: 240 }]);
  const paidRoot = { ...root, transfer: true };
  assert.deepEqual(reminderGroups(sess56([paidRoot, fr])), [{ payer: 'ชมพู่', payerPaid: true, names: ['เพื่อนชมพู่'], friends: ['เพื่อนชมพู่'], count: 1, amount: 120 }]);
  assert.deepEqual(reminderGroups(sess56([paidRoot, { ...fr, cash: true }])), []);
  assert.deepEqual(reminderGroups(sess56([PP('ฟ้าใส'), PP('โอ๊ต')])).map(g => [g.payer, g.count, g.amount]), [['ฟ้าใส', 1, 120], ['โอ๊ต', 1, 120]]);
});

test('56-3 planReminders: a pending slip from the friend OR the root drops the whole group', () => {
  const root = PP('ชมพู่'), fr = PP('เพื่อนชมพู่', { payerId: root.id });
  const sessions = pickSessions([{ id: 'S', data: { ...SESS(), players: [root, fr, PP('ฟ้าใส')] } }]);
  const cfg = remindConfig({ ...ENV, REMIND_STAGES: 'g1' });
  const plan = pend => planReminders({ sessions, pending: new Set(pend), now: NOW, cfg })[0].groups.map(g => g.payer);
  assert.deepEqual(plan([]), ['ชมพู่', 'ฟ้าใส']);
  assert.deepEqual(plan(['เพื่อนชมพู่']), ['ฟ้าใส']);
  assert.deepEqual(plan(['ชมพู่']), ['ฟ้าใส']);
});

const G56 = [{ payer: 'ชมพู่', payerPaid: false, names: ['ชมพู่', 'เพื่อนชมพู่'], friends: ['เพื่อนชมพู่'], count: 2, amount: 240 },
             { payer: 'มะปราง', payerPaid: true, names: ['น้องมะปราง'], friends: ['น้องมะปราง'], count: 1, amount: 120 },
             { payer: 'ฟ้าใส', payerPaid: false, names: ['ฟ้าใส'], friends: [], count: 1, amount: 120 }];
const ITEM56 = { stage: 'g1', dateDisplay: '4 มกราคม 2570', per: 120, groups: G56, count: 4 };

test('56-4 OWNER CHOICE: group text shows each payer WITH the friends and the combined amount', () => {
  const g = groupText(ITEM56);
  assert.ok(g.includes('• ชมพู่ + เพื่อนชมพู่ ค้างรวม 240 บาท'), g);
  assert.ok(g.includes('• น้องมะปราง (มะปรางดูแล) ค้าง 120 บาท'), g);      // ผู้จ่ายจ่ายส่วนตัวแล้ว → แสดงเฉพาะยอดของเพื่อน ไม่เหมือนผู้จ่ายค้างด้วย
  assert.ok(!g.includes('มะปราง จ่ายให้') && !g.includes('รวม 1 คน'), g);
  assert.ok(g.includes('ถ้าจ่ายแล้ว ขออภัยนะ แจ้งแอดมินได้เลย'), 'softener');
  assert.ok(g.includes('• ฟ้าใส\n') || g.includes('• ฟ้าใส'), g);
  assert.ok(!g.includes('ฟ้าใส (รวม'), 'single person has no amount');
  assert.ok(g.includes('คนละ 120 บาท'));
  assert.ok(groupText({ ...ITEM56, stage: 'g2' }).includes('• ชมพู่ + เพื่อนชมพู่ ค้างรวม 240 บาท'));
});

test('56-5 admin DM keeps the full list per payer and the total', () => {
  const a = adminText(ITEM56, 2);
  assert.ok(a.includes('ชมพู่: ชมพู่, เพื่อนชมพู่ = 240 บาท'));
  assert.ok(a.includes('มะปราง: น้องมะปราง = 120 บาท'));
  assert.ok(a.includes('รวม 480 บาท') && a.includes('4 คน') && a.includes('สลิปรอตรวจในแอป 2 ใบ'));
});

test('56-6 dry run / claim / response body: no names; claim count = total unpaid people', async () => {
  const st = { claimed: new Set(), pushes: [], used: 0, claimBodies: [] };
  const sessions = [doc('G', '2027-01-04', [PP('ชมพู่'), PP('เพื่อนชมพู่', { payerId: 'pชมพู่' }), PP('ฟ้าใส')])];
  const base = fixRoutes({ ...st, sessions });
  const routes = base.map(r => r[1].source.includes('slip_reminders\\?documentId') ? ['POST', r[1], req => { st.claimBodies.push(JSON.parse(req.body)); return r[2](req); }] : r);
  // payerId ต้องผ่านการถอดรหัส: ใช้ doc ที่มี payerId ใน fields
  const withPayer = sessionDoc('G', { ...SESS(), players: [PP('ชมพู่'), PP('เพื่อนชมพู่', { payerId: 'pชมพู่' }), PP('ฟ้าใส')] });
  withPayer.document.fields.players.arrayValue.values[1].mapValue.fields.payerId = { stringValue: 'pชมพู่' };
  const f = fakeFetch(routes.map(r => r[1].source.includes('runQuery') ? ['POST', r[1], rq => ({ json: JSON.parse(rq.body).structuredQuery.from[0].collectionId === 'payment_sessions' ? [withPayer] : [] })] : r));
  const out = await handleRemindRequest({ secret: SEC }, { ...ENV, REMIND_STAGES: 'g1' }, { fetchFn: f, now: NOW });
  assert.equal(out.body.sent[0].result, 'sent');
  assert.equal(st.claimBodies[0].fields.count.integerValue, '3');
  for(const n of ['ชมพู่', 'เพื่อนชมพู่', 'ฟ้าใส']) assert.ok(!JSON.stringify(out.body).includes(n));
  const push = f.calls.find(c => /message\/push/.test(c.url));
  assert.ok(JSON.parse(push.body).messages[0].text.includes('• ชมพู่ + เพื่อนชมพู่ ค้างรวม 240 บาท'));
});

test('remind only for collect == "on": not started / closed sessions are never reminded; reopened ones are', async () => {
  for(const [collect, due] of [[null, 0], ['done', 0], ['on', 1]]){
    const posted = [], f = fakeFetch(routes({ posted, sessions: [sessionDoc('S1', SESS({ collect }))] }));
    const out = await runReminders({ ...ENV, REMIND_STAGES: 'g1' }, { fetchFn: f, now: NOW });
    assert.equal(out.due, due, String(collect));
    assert.equal(posted.filter(p => p.op === 'push').length, due);
  }
});
