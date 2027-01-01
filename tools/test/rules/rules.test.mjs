// เทสต์ firestore.rules กับ emulator (project demo- → ไม่มีทางแตะของจริง) · uid = 'line:<userId>' จาก custom token
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, collection, query, where, getDocs, orderBy, limit } from 'firebase/firestore';
import fs from 'node:fs';
import test from 'node:test';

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

test('R9 the real cashier payload captured from payment.html is accepted', async () => {
  const { before, write } = JSON.parse(fs.readFileSync(new URL('../../../_test/replay-cashier.json', import.meta.url), 'utf8'),
    (k, v) => v && typeof v === 'object' && '__ts' in v ? new Date(v.__ts) : v);
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'payment_sessions/CUR'), before); });
  await assertSucceeds(setDoc(doc(as('line:Ucash'), 'payment_sessions/CUR'), write, { merge: true }));
});

test.after(async () => { await env.cleanup(); });
