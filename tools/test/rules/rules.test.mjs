// เทสต์ firestore.rules กับ emulator (project demo- → ไม่มีทางแตะของจริง) · uid = 'line:<userId>' จาก custom token
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, collection, query, where, getDocs, orderBy, limit, writeBatch, serverTimestamp, deleteField } from 'firebase/firestore';
import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

const env = await initializeTestEnvironment({ projectId: 'demo-badminton',
  firestore: { rules: fs.readFileSync(new URL('../../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8089 } });
const as = (uid, provider = 'custom') => env.authenticatedContext(uid, { firebase: { sign_in_provider: provider } }).firestore();
const players = [{ id: 'p1', name: 'เอ', cash: false, transfer: false }, { id: 'p2', name: 'บี', cash: false, transfer: false, payerId: 'p1' }];
const base = { date: '2027-01-01', status: 'open', players, courts: [{ name: 'A', hours: 2 }], courtRate: 220, courtFee: 440,
  shuttlePrice: 75, shuttleCount: 2, billFinalAt: null, createdAt: new Date(1700000000123), perPerson: 120, cashCount: 0 };
const PRIVATE = ['pool_state/singleton', 'shuttle_stock/singleton', 'slip_payments/T1', 'slip_aliases/k', 'slip_reminders/r'];

test.beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, 'app_admins/line:Uadmin'), { role: 'admin', label: 'a' });
    await setDoc(doc(db, 'app_admins/line:Ucash'), { role: 'cashier', label: 'c' });
    await setDoc(doc(db, 'app_admins/line:Ulegacy'), { label: 'no role' });
    await setDoc(doc(db, 'app_admins/oldUid'), { role: 'admin', label: 'not a LINE uid' });
    await setDoc(doc(db, 'payment_sessions/OPEN'), base);
    await setDoc(doc(db, 'payment_sessions/DONE'), { ...base, status: 'complete', completedAt: new Date() });
    await setDoc(doc(db, 'pool_state/singleton'), { transactions: [] });
    await setDoc(doc(db, 'shuttle_stock/singleton'), { events: [] });
    await setDoc(doc(db, 'slip_payments/T1'), { status: 'new', senderName: 'x', amount: 120 });
    await setDoc(doc(db, 'slip_aliases/k'), { names: ['เอ'] });
    await setDoc(doc(db, 'slip_reminders/r'), { result: 'x' });
  });
});

for(const [who, make] of [
  ['R1 unauthenticated', () => env.unauthenticatedContext().firestore()],
  ['R2 anonymous', () => as('anon1', 'anonymous')],
  ['R3 LINE user not in app_admins', () => as('line:Urandom')],
  ['R4 LINE user whose doc has no role', () => as('line:Ulegacy')],
  ['R7 non-LINE uid even with an admin doc', () => as('oldUid', 'anonymous')],
]){
  test(`${who}: reads open only, cannot delete/overwrite sessions or read private data`, async () => {
    const db = make();
    await assertSucceeds(getDoc(doc(db, 'payment_sessions/OPEN')));
    await assertSucceeds(getDocs(query(collection(db, 'payment_sessions'), where('status', '==', 'open'), limit(20))));
    await assertSucceeds(getDoc(doc(db, 'payment_sessions/MISSING')));
    await assertFails(getDoc(doc(db, 'payment_sessions/DONE')));
    await assertFails(getDocs(query(collection(db, 'payment_sessions'), orderBy('date', 'desc'), limit(30))));
    await assertFails(getDocs(collection(db, 'payment_sessions')));
    for(const p of [...PRIVATE, 'app_admins/line:Uadmin']) await assertFails(getDoc(doc(db, p)));
    await assertFails(deleteDoc(doc(db, 'payment_sessions/OPEN')));
    await assertFails(deleteDoc(doc(db, 'payment_sessions/DONE')));
    await assertFails(setDoc(doc(db, 'payment_sessions/OPEN'), { players: [] }, { merge: true }));
    await assertFails(setDoc(doc(db, 'payment_sessions/OPEN'), base));
    await assertFails(addDoc(collection(db, 'payment_sessions'), base));
    await assertFails(updateDoc(doc(db, 'slip_payments/T1'), { status: 'ignored', ignoredAt: new Date() }));
    await assertFails(setDoc(doc(db, 'pool_state/singleton'), { transactions: [] }));
    await assertFails(setDoc(doc(db, 'app_admins/line:Urandom'), { role: 'admin' }));
  });
}

test('R5 admin: sessions, pool, stock, slips', async () => {
  const db = as('line:Uadmin');
  await assertSucceeds(getDoc(doc(db, 'app_admins/line:Uadmin')));
  await assertSucceeds(getDocs(query(collection(db, 'payment_sessions'), orderBy('date', 'desc'), limit(30))));
  await assertSucceeds(getDoc(doc(db, 'payment_sessions/DONE')));
  await assertSucceeds(setDoc(doc(db, 'payment_sessions/DONE'), { players }, { merge: true }));
  await assertSucceeds(addDoc(collection(db, 'payment_sessions'), base));
  for(const p of PRIVATE) await assertSucceeds(getDoc(doc(db, p)));
  await assertSucceeds(setDoc(doc(db, 'pool_state/singleton'), { transactions: [] }, { merge: true }));
  await assertSucceeds(getDocs(query(collection(db, 'slip_payments'), where('status', '==', 'new'))));
  await assertSucceeds(updateDoc(doc(db, 'slip_payments/T1'), { status: 'ignored', ignoredAt: new Date() }));
  await assertFails(deleteDoc(doc(db, 'slip_payments/T1')));
  await assertFails(setDoc(doc(db, 'app_admins/line:Unew'), { role: 'admin' }));
  await assertSucceeds(deleteDoc(doc(db, 'payment_sessions/DONE')));
});

test('R5b admin may match or ignore an other_receiver slip; nobody else; no other transitions', async () => {
  await env.withSecurityRulesDisabled(async c => { const f = c.firestore(); for(const id of ['O1', 'O2', 'O3']) await setDoc(doc(f, 'slip_payments/' + id), { status: 'other_receiver', amount: 120 }); });
  const db = as('line:Uadmin');
  await assertSucceeds(getDocs(query(collection(db, 'slip_payments'), where('status', '==', 'other_receiver'))));
  await assertFails(updateDoc(doc(as('line:Ucash'), 'slip_payments/O1'), { status: 'ignored', ignoredAt: new Date() }));
  await assertFails(updateDoc(doc(db, 'slip_payments/O1'), { status: 'new' }));
  await assertFails(updateDoc(doc(db, 'slip_payments/O1'), { status: 'applied', amount: 1 }));
  await assertSucceeds(updateDoc(doc(db, 'slip_payments/O1'), { status: 'ignored', ignoredAt: new Date() }));
  await assertSucceeds(updateDoc(doc(db, 'slip_payments/O2'), { status: 'applied', sessionId: 'OPEN', sessionIds: ['OPEN'], playerNames: ['เอ'], appliedAuto: false, appliedAt: new Date() }));
  await assertSucceeds(updateDoc(doc(db, 'slip_payments/O3'), { status: 'cash', cashMarkedAt: new Date(), cashMarkedBy: 'line:Uadmin', cashSessionId: '' }));
  await assertFails(updateDoc(doc(db, 'slip_payments/O1'), { status: 'applied' }));
});

test('R6 cashier: tick in the open session only; no delete, no complete', async () => {
  const db = as('line:Ucash');
  const ticked = players.map(p => p.id === 'p1' ? { ...p, cash: true } : p);
  await assertSucceeds(setDoc(doc(db, 'payment_sessions/OPEN'), { ...base, players: ticked, cashCount: 1, updatedAt: new Date(), lastWriterId: 'w1' }, { merge: true }));
  await assertFails(setDoc(doc(db, 'payment_sessions/OPEN'), { status: 'complete', completedAt: new Date() }, { merge: true }));
  await assertFails(setDoc(doc(db, 'payment_sessions/OPEN'), { players: [ticked[0]] }, { merge: true }));
  await assertFails(setDoc(doc(db, 'payment_sessions/OPEN'), { date: '2026-12-31' }, { merge: true }));
  await assertFails(setDoc(doc(db, 'payment_sessions/OPEN'), { players: 'x' }, { merge: true }));
  await assertFails(setDoc(doc(db, 'payment_sessions/DONE'), { players: ticked }, { merge: true }));
  await assertFails(deleteDoc(doc(db, 'payment_sessions/OPEN')));
  await assertFails(addDoc(collection(db, 'payment_sessions'), base));
  await assertFails(getDoc(doc(db, 'payment_sessions/DONE')));
  await assertSucceeds(getDoc(doc(db, 'app_admins/line:Ucash')));
  await assertFails(getDoc(doc(db, 'app_admins/line:Uadmin')));
  for(const p of PRIVATE) await assertFails(getDoc(doc(db, p)));
});

test('R8 bot (service account bypasses rules) can create slips', async () => {
  await env.withSecurityRulesDisabled(async c => { await assertSucceeds(setDoc(doc(c.firestore(), 'slip_payments/T2'), { status: 'new' })); });
});

test('R10 index/admin/pairing/randomize collections stay open without login', async () => {
  const db = env.unauthenticatedContext().firestore();
  for(const c of ['players', 'scores', 'config', 'play_sessions']){
    await assertSucceeds(setDoc(doc(db, c + '/x'), { a: 1 }));
    await assertSucceeds(getDocs(collection(db, c)));
    await assertSucceeds(deleteDoc(doc(db, c + '/x')));
  }
});

test('R9 the real cashier batch captured from payment.html is accepted', async () => {
  const { before, write, ledger } = JSON.parse(fs.readFileSync(new URL('../../../_test/replay-cashier.json', import.meta.url), 'utf8'),
    (k, v) => v && typeof v === 'object' && '__ts' in v ? new Date(v.__ts) : v);
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'payment_sessions/CUR'), before); });
  const db = as('line:Ucash'), b = writeBatch(db);
  assert.equal(ledger.length, 1);
  b.set(doc(db, 'payment_sessions/CUR'), write, { merge: true });
  ledger.forEach(e => b.set(doc(db, 'payment_sessions/CUR/ledger', e.id), { ...e.data, by: 'line:Ucash', at: serverTimestamp() }));
  await assertSucceeds(b.commit());
});

/* ── ประวัติรับเงิน ── */
const who = { 'line:Uadmin': ['admin', 'a'], 'line:Ucash': ['cashier', 'c'] };
const entry = (uid, x = {}) => ({ pid: 'p1', name: 'เอ', op: 'pay', method: 'cash', amount: 120, k: 1, source: 'hand', by: uid,
  byRole: (who[uid] || ['admin'])[0], byLabel: (who[uid] || [, 'a'])[1], at: serverTimestamp(), tickedAt: new Date(), seq: 0, ...x });
const eid = e => (e.op === 'reverse' ? 'r_' : 'p_') + e.pid + '_' + e.k;
const put = (db, sid, e, id = eid(e)) => setDoc(doc(db, `payment_sessions/${sid}/ledger/${id}`), e);
const A = () => as('line:Uadmin'), C = () => as('line:Ucash');
const seedDocs = map => env.withSecurityRulesDisabled(async c => { const db = c.firestore(); for(const [p, d] of Object.entries(map)) await setDoc(doc(db, p), d); });

test('L1 admin creates on open and done; cashier only on open and only source hand', async () => {
  await assertSucceeds(put(A(), 'OPEN', entry('line:Uadmin')));
  await assertSucceeds(put(A(), 'DONE', entry('line:Uadmin')));
  await assertSucceeds(put(C(), 'OPEN', entry('line:Ucash', { pid: 'p2' })));
  await assertFails(put(C(), 'DONE', entry('line:Ucash', { pid: 'p2' })));
  for(const source of ['slip', 'slip-auto', 'remove']) await assertFails(put(C(), 'OPEN', entry('line:Ucash', { pid: 'x', source })));
  await assertSucceeds(put(A(), 'OPEN', entry('line:Uadmin', { pid: 'p3', source: 'slip-auto', slipId: 'T1', memberId: 'M1' })));
});

test('L2 forged or malformed entries are rejected', async () => {
  const db = C();
  const bad = [{ by: 'line:Uadmin' }, { byRole: 'admin' }, { byLabel: 'someone' }, { at: new Date() }, { extra: 1 }, { op: 'edit' },
    { amount: -1 }, { amount: '120' }, { seq: -1 }, { name: 'x'.repeat(61) }];
  for(const x of bad) await assertFails(put(db, 'OPEN', entry('line:Ucash', x), 'p_p1_1'));
  for(const f of ['tickedAt', 'amount', 'by']){ const e = entry('line:Ucash'); delete e[f]; await assertFails(put(db, 'OPEN', e, 'p_p1_1')); }
  await assertSucceeds(put(db, 'OPEN', entry('line:Ucash')));
});

test('L3 entry ids are fixed by op/pid/k', async () => {
  await assertFails(put(A(), 'OPEN', entry('line:Uadmin', { k: 0 })));
  await assertFails(put(A(), 'OPEN', entry('line:Uadmin'), 'p_p1_2'));
  await assertFails(put(A(), 'OPEN', entry('line:Uadmin', { op: 'reverse', k: 0 }), 'p_p1_0'));
  await assertFails(put(A(), 'OPEN', entry('line:Uadmin'), 'random'));
});

test('L4 a reverse mirrors its pay entry, once; k=0 reverse for legacy ticks', async () => {
  const db = A(), r = x => entry('line:Uadmin', { op: 'reverse', ...x });
  await assertSucceeds(put(db, 'OPEN', entry('line:Uadmin')));
  await assertFails(put(db, 'OPEN', r({ amount: 100 })));
  await assertFails(put(db, 'OPEN', r({ method: 'transfer' })));
  await assertFails(put(db, 'OPEN', r({ k: 2 })));
  await assertSucceeds(put(db, 'OPEN', r()));
  await assertFails(put(db, 'OPEN', r({ seq: 1 })));
  await assertSucceeds(put(db, 'OPEN', r({ pid: 'p9', k: 0 })));
});

test('L5 no update/delete for anyone; only admin reads; outsiders cannot create', async () => {
  await assertSucceeds(put(A(), 'OPEN', entry('line:Uadmin')));
  const path = 'payment_sessions/OPEN/ledger/p_p1_1';
  for(const db of [A(), C()]){
    await assertFails(updateDoc(doc(db, path), { amount: 1 }));
    await assertFails(deleteDoc(doc(db, path)));
  }
  await assertSucceeds(getDoc(doc(A(), path)));
  await assertSucceeds(getDocs(collection(A(), 'payment_sessions/OPEN/ledger')));
  for(const db of [C(), env.unauthenticatedContext().firestore(), as('anon1', 'anonymous'), as('line:Urandom')]){
    await assertFails(getDoc(doc(db, path)));
    await assertFails(getDocs(collection(db, 'payment_sessions/OPEN/ledger')));
  }
  for(const [db, uid] of [[env.unauthenticatedContext().firestore(), 'x'], [as('anon1', 'anonymous'), 'anon1'], [as('line:Urandom'), 'line:Urandom']])
    await assertFails(put(db, 'OPEN', entry(uid, { pid: 'p8' })));
});

test('L6 no entry on a missing session; a new session + entry in one batch is fine', async () => {
  await assertFails(put(A(), 'NOPE', entry('line:Uadmin')));
  const db = A(), b = writeBatch(db);
  b.set(doc(db, 'payment_sessions/NEW'), base);
  b.set(doc(db, 'payment_sessions/NEW/ledger/p_p1_1'), entry('line:Uadmin'));
  await assertSucceeds(b.commit());
});

const tickBatch = (db, uid, entries) => {
  const b = writeBatch(db);
  b.set(doc(db, 'payment_sessions/OPEN'), { players: players.map(p => p.id === 'p1' ? { ...p, cash: true, payK: 1, payAmt: 120 } : p), cashCount: 1 }, { merge: true });
  entries.forEach(e => b.set(doc(db, 'payment_sessions/OPEN/ledger', eid(e)), e));
  return b.commit();
};
test('L7 cashier tick + entry in one batch; one bad entry rejects the whole batch', async () => {
  await assertFails(tickBatch(C(), 'line:Ucash', [entry('line:Ucash'), entry('line:Ucash', { pid: 'p2', byLabel: 'no' })]));
  assert.equal((await getDoc(doc(C(), 'payment_sessions/OPEN'))).data().players[0].cash, false);
  await assertSucceeds(tickBatch(C(), 'line:Ucash', [entry('line:Ucash')]));
});

test('L12 admin batch: session + 30 pay entries', async () => {
  await assertSucceeds(tickBatch(A(), 'line:Uadmin', Array.from({ length: 30 }, (_, i) => entry('line:Uadmin', { pid: 'q' + i, seq: i }))));
});

const reverses = async n => {
  await seedDocs(Object.fromEntries(Array.from({ length: n }, (_, i) => [`payment_sessions/OPEN/ledger/p_q${i}_1`, entry('line:Uadmin', { pid: 'q' + i, at: new Date() })])));
  return tickBatch(A(), 'line:Uadmin', Array.from({ length: n }, (_, i) => entry('line:Uadmin', { pid: 'q' + i, op: 'reverse', source: 'remove', seq: i })));
};
test('L13 admin batch: session + 15 reverses (the client cap) is accepted', async () => { await assertSucceeds(reverses(15)); });
test('L13b the rules read limit is real: 20 reverses in one batch are rejected', async () => { await assertFails(reverses(20)); });

/* ── สมาชิกประจำ / วิธีคิดเงิน ── */
test('M1/M2 members: admin only, validated, never deleted; the open session with the new fields stays public', async () => {
  const m = { displayName: 'เอ', aliases: [], createdAt: new Date(), updatedAt: new Date() };
  await assertSucceeds(setDoc(doc(A(), 'member_roster/M1'), m));
  await assertSucceeds(updateDoc(doc(A(), 'member_roster/M1'), { aliases: ['บี'], updatedAt: new Date() }));
  await assertSucceeds(getDocs(collection(A(), 'member_roster')));
  for(const x of [{ displayName: '' }, { displayName: 'x'.repeat(31) }, { aliases: 'x' }, { role: 'admin' }, { note: 'x'.repeat(201) }])
    await assertFails(setDoc(doc(A(), 'member_roster/M2'), { ...m, ...x }));
  await assertFails(deleteDoc(doc(A(), 'member_roster/M1')));
  for(const db of [C(), env.unauthenticatedContext().firestore()]){
    await assertFails(getDoc(doc(db, 'member_roster/M1')));
    await assertFails(setDoc(doc(db, 'member_roster/M3'), m));
  }
  await seedDocs({ 'payment_sessions/OPEN': { ...base, billing: { mode: 'buffet', price: 180, hours: 3 }, players: [{ ...players[0], memberId: 'M1', payK: 1, payAmt: 180 }] } });
  await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'payment_sessions/OPEN')));
});

test('B1 app_settings/billing: admin only and validated; config stays as before', async () => {
  const s = { mode: 'buffet', buffetPrice: 180, buffetHours: 3, updatedAt: new Date(), updatedBy: 'line:Uadmin' };
  const path = 'app_settings/billing';
  await assertSucceeds(setDoc(doc(A(), path), s));
  await assertSucceeds(getDoc(doc(A(), path)));
  await assertSucceeds(setDoc(doc(A(), path), { ...s, mode: 'equal', buffetPrice: 0, buffetHours: 2.5 }));
  for(const x of [{ mode: 'game' }, { buffetPrice: 180.5 }, { buffetPrice: 10001 }, { buffetHours: 25 }, { updatedBy: 'line:Ucash' }, { extra: 1 }])
    await assertFails(setDoc(doc(A(), path), { ...s, ...x }));
  await assertFails(setDoc(doc(A(), 'app_settings/other'), s));
  await assertFails(deleteDoc(doc(A(), path)));
  for(const db of [C(), env.unauthenticatedContext().firestore()]){
    await assertFails(getDoc(doc(db, path)));
    await assertFails(setDoc(doc(db, path), s));
  }
});

test('B2 cashier cannot change the billing snapshot', async () => {
  const billing = { mode: 'buffet', price: 180, hours: 3 };
  await seedDocs({ 'payment_sessions/OPEN': { ...base, billing } });
  await assertFails(setDoc(doc(C(), 'payment_sessions/OPEN'), { players, billing: { ...billing, price: 1 } }, { merge: true }));
  await assertSucceeds(setDoc(doc(C(), 'payment_sessions/OPEN'), { players, billing }, { merge: true }));
});

test('F1 cashier: price, cost and bill-lock fields are admin only', async () => {
  const ref = doc(C(), 'payment_sessions/OPEN');
  for(const x of [{ perPerson: 1 }, { priceOverride: 1 }, { priceOverrideManual: true }, { billFinalAt: '2027-01-01T00:00:00Z' }, { billing: { mode: 'buffet', price: 1 } }, { totalCost: 1 }, { courtRate: 1 }])
    await assertFails(setDoc(ref, { players, ...x }, { merge: true }));
  await assertSucceeds(setDoc(doc(A(), 'payment_sessions/OPEN'), { players, perPerson: 130 }, { merge: true }));
});

test('F2 pay amount must be > 0; time-based k is accepted and still mirrored', async () => {
  await assertFails(put(A(), 'OPEN', entry('line:Uadmin', { amount: 0 })));
  await assertFails(put(C(), 'OPEN', entry('line:Ucash', { amount: 0 })));
  const k = Date.now();
  await assertSucceeds(put(C(), 'OPEN', entry('line:Ucash', { k })));
  await assertFails(put(C(), 'OPEN', entry('line:Ucash', { k, op: 'reverse', amount: 1 })));
  await assertSucceeds(put(C(), 'OPEN', entry('line:Ucash', { k, op: 'reverse' })));
});

test('F3 legacy k=0 reversal is admin only; cashier may get r_* only', async () => {
  const legacy = uid => entry(uid, { op: 'reverse', k: 0 });
  await assertFails(put(C(), 'OPEN', legacy('line:Ucash')));
  await assertSucceeds(put(A(), 'OPEN', legacy('line:Uadmin')));
  await assertSucceeds(getDoc(doc(C(), 'payment_sessions/OPEN/ledger/r_p1_0')));
  await assertSucceeds(getDoc(doc(C(), 'payment_sessions/OPEN/ledger/r_missing_1')));
  await assertFails(getDoc(doc(C(), 'payment_sessions/OPEN/ledger/p_p1_1')));
  await assertFails(getDocs(collection(C(), 'payment_sessions/OPEN/ledger')));
  for(const db of [env.unauthenticatedContext().firestore(), as('line:Urandom')]) await assertFails(getDoc(doc(db, 'payment_sessions/OPEN/ledger/r_p1_0')));
});

test('F4 collect window fields are admin only (cashier may read and tick, never start/stop)', async () => {
  const ref = doc(C(), 'payment_sessions/OPEN');
  for(const x of [{ collect: 'on' }, { collect: 'done' }, { collectOnAt: new Date() }, { collectDoneAt: new Date() }, { collectDoneBulk: 'b1' }, { collectBy: 'line:Ucash' }, { collectByLabel: 'c' }])
    await assertFails(setDoc(ref, { players, ...x }, { merge: true }));
  await assertSucceeds(updateDoc(doc(A(), 'payment_sessions/OPEN'), { collect: 'on', collectOnAt: new Date(), collectBy: 'line:Uadmin', collectByLabel: 'a' }));
  await assertFails(updateDoc(ref, { collect: deleteField() }));
  await assertSucceeds(setDoc(ref, { players, cashCount: 0 }, { merge: true }));   // ติ๊กได้ตามเดิมในรอบที่กำลังเก็บ
  await assertSucceeds(getDocs(query(collection(A(), 'payment_sessions'), where('collect', '==', 'on'))));
  await assertFails(updateDoc(doc(as('line:Urandom'), 'payment_sessions/OPEN'), { collect: 'done' }));
});

test.after(async () => { await env.cleanup(); });
