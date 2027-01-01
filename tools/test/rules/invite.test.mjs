// เทสต์ rules ของลิงก์เชิญทีมงาน (5.9) · emulator เท่านั้น (project demo-) · uid/ชื่อสมมุติทั้งหมด
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, writeBatch, serverTimestamp, Timestamp } from 'firebase/firestore';
import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

const env = await initializeTestEnvironment({ projectId: 'demo-badminton',
  firestore: { rules: fs.readFileSync(new URL('../../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8089 } });
const U = c => 'line:U' + c.repeat(32);
const SUPER = U('a'), SUPER2 = U('b'), ADMIN = U('c'), CASH = U('d'), NEWB = U('e'), OTHER = U('f');
const PIC = 'https://profile.line-scdn.net/test-pic';
const as = (uid, name = 'ผู้ทดสอบ') => env.authenticatedContext(uid, { lname: name, lpic: PIC }).firestore();
const H = 3600e3;
const inFuture = ms => Timestamp.fromMillis(Date.now() + ms);

test.after(() => env.cleanup());
test.beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, 'app_admins/' + SUPER), { role: 'admin', super: true, label: 'ต้นกล้า' });
    await setDoc(doc(db, 'app_admins/' + SUPER2), { role: 'admin', super: true, label: 'ซุปเปอร์สอง' });
    await setDoc(doc(db, 'app_admins/' + ADMIN), { role: 'admin', label: 'แอดมินทดสอบ' });
    await setDoc(doc(db, 'app_admins/' + CASH), { role: 'cashier', label: 'คนเก็บทดสอบ' });
    await setDoc(doc(db, 'payment_sessions/OPEN'), { status: 'open', players: [{ id: 'p1', name: 'เอ' }] });
    await setDoc(doc(db, 'pool_state/singleton'), { transactions: [] });
    const inv = (id, x) => setDoc(doc(db, 'staff_invites/' + id), { role: 'cashier', status: 'open',
      createdAt: Timestamp.now(), expiresAt: inFuture(24 * H), ...x });
    await inv('INVOPEN0000000000000');
    await inv('INVADMIN000000000000', { role: 'admin' });
    await inv('INVEXPIRED0000000000', { expiresAt: Timestamp.fromMillis(Date.now() - 60e3) });
    await inv('INVCLAIMED0000000000', { status: 'claimed', claimedBy: NEWB, claimedAt: Timestamp.now(), claimName: 'ปลาทู', claimPic: PIC, claimCode: '4821' });
    await inv('INVCLAIMEDEXP0000000', { status: 'claimed', claimedBy: NEWB, claimedAt: Timestamp.now(), claimName: 'ปลาทู', claimPic: PIC, claimCode: '4821',
      expiresAt: Timestamp.fromMillis(Date.now() - 60e3) });
    await inv('INVCASHCLAIM00000000', { role: 'admin', status: 'claimed', claimedBy: CASH, claimedAt: Timestamp.now(), claimName: 'คนเก็บทดสอบ', claimPic: PIC, claimCode: '4821' });
  });
});

const newInvite = (uid, id = 'NEWINVITE00000000000', x = {}) => setDoc(doc(as(uid), 'staff_invites/' + id),
  { role: 'cashier', status: 'open', createdAt: serverTimestamp(), expiresAt: inFuture(24 * H), ...x });
const claim = (uid, id, x = {}, name = 'ปลาทู') => updateDoc(doc(as(uid, name), 'staff_invites/' + id),
  { status: 'claimed', claimedBy: uid, claimedAt: serverTimestamp(), claimName: name, claimPic: PIC, claimCode: '4821', ...x });
function approve(by, code, target, role, { prevRole = '', logId = 'LOG' + code.slice(0, 6), inviteId = code, merge = false, approvedCode = '4821', label = 'ปลาทู', log = {}, inv = {} } = {}){
  const db = as(by); const b = writeBatch(db);
  b.update(doc(db, 'staff_invites/' + code), { status: 'approved', approvedAt: serverTimestamp(), approvedCode, ...inv });
  b.set(doc(db, 'app_admins/' + target), { role, label, grantedBy: by, grantedAt: serverTimestamp(), prevRole, logId, inviteId }, { merge });
  b.set(doc(db, 'role_log/' + logId), { target, role, prevRole, by, at: serverTimestamp(), targetName: label, inviteId: code, ...log });
  return b.commit();
}
function setRole(by, target, role, prevRole, logId = 'LOGSET', targetName = target === CASH ? 'คนเก็บทดสอบ' : target === SUPER2 ? 'ซุปเปอร์สอง' : target === ADMIN ? 'แอดมินทดสอบ' : target === SUPER ? 'ต้นกล้า' : ''){
  const db = as(by); const b = writeBatch(db);
  b.set(doc(db, 'app_admins/' + target), { role, grantedBy: by, grantedAt: serverTimestamp(), prevRole, logId }, { merge: true });
  b.set(doc(db, 'role_log/' + logId), { target, role, prevRole, by, at: serverTimestamp(), targetName });
  return b.commit();
}

/* ── allowed ── */
test('INV-A1 super creates invite; newcomer reads by code, claims (name from token); super approves -> cashier works', async () => {
  await assertSucceeds(newInvite(SUPER));
  await assertSucceeds(getDoc(doc(as(NEWB), 'staff_invites/NEWINVITE00000000000')));
  await assertSucceeds(claim(NEWB, 'NEWINVITE00000000000'));
  await assertSucceeds(approve(SUPER, 'NEWINVITE00000000000', NEWB, 'cashier'));
  await assertSucceeds(getDoc(doc(as(NEWB), 'app_admins/' + NEWB)));
  await assertSucceeds(updateDoc(doc(as(NEWB), 'payment_sessions/OPEN'), { players: [{ id: 'p1', name: 'เอ', cash: true }] }));
});
test('INV-A2 super lists invites/staff; revokes a cashier (role member) -> cashier loses write', async () => {
  await assertSucceeds(getDocs(collection(as(SUPER), 'staff_invites')));
  await assertSucceeds(getDocs(collection(as(SUPER), 'app_admins')));
  await assertSucceeds(setRole(SUPER, CASH, 'member', 'cashier'));
  await assertFails(updateDoc(doc(as(CASH), 'payment_sessions/OPEN'), { players: [{ id: 'p1', name: 'เอ', cash: true }] }));
});
test('INV-A3 super cancels a claimed invite ("ไม่ใช่คนนี้")', async () => {
  await assertSucceeds(updateDoc(doc(as(SUPER), 'staff_invites/INVCLAIMED0000000000'), { status: 'cancelled', cancelledAt: serverTimestamp() }));
});
test('INV-A4 super promotes an existing cashier via an invite the cashier claimed (update path)', async () => {
  await assertSucceeds(approve(SUPER, 'INVCASHCLAIM00000000', CASH, 'admin', { prevRole: 'cashier', merge: true, label: 'คนเก็บทดสอบ' }));
});

/* ── denied ── */
test('INV-D1 claim alone grants nothing', async () => {
  await assertSucceeds(claim(NEWB, 'INVOPEN0000000000000'));
  const db = as(NEWB);
  await assertFails(updateDoc(doc(db, 'payment_sessions/OPEN'), { players: [] }));
  await assertFails(getDoc(doc(db, 'pool_state/singleton')));
  await assertFails(getDoc(doc(db, 'app_admins/' + SUPER)));
});
test('INV-D2 self-approve: claimer approves own claim; creator or another super claims', async () => {
  await assertFails(approve(NEWB, 'INVCLAIMED0000000000', NEWB, 'cashier'));
  await assertFails(claim(SUPER, 'INVOPEN0000000000000'));
  await assertFails(claim(SUPER2, 'INVOPEN0000000000000'));
});
test('INV-D3 reuse: second claim; claim/approve after approved or cancelled', async () => {
  await assertFails(claim(OTHER, 'INVCLAIMED0000000000'));
  await assertSucceeds(approve(SUPER, 'INVCLAIMED0000000000', NEWB, 'cashier'));
  await assertFails(claim(OTHER, 'INVCLAIMED0000000000'));
  await assertFails(approve(SUPER, 'INVCLAIMED0000000000', NEWB, 'cashier', { logId: 'LOG2' }));
  await assertSucceeds(updateDoc(doc(as(SUPER), 'staff_invites/INVOPEN0000000000000'), { status: 'cancelled', cancelledAt: serverTimestamp() }));
  await assertFails(claim(OTHER, 'INVOPEN0000000000000'));
});
test('INV-D4 expired: claim after expiry; approve after expiry', async () => {
  await assertFails(claim(NEWB, 'INVEXPIRED0000000000'));
  await assertFails(approve(SUPER, 'INVCLAIMEDEXP0000000', NEWB, 'cashier'));
});
test('INV-D5 non-super approving: admin, cashier, newcomer', async () => {
  for(const who of [ADMIN, CASH, OTHER]) await assertFails(approve(who, 'INVCLAIMED0000000000', NEWB, 'cashier'));
});
test('INV-D6 cashier escalation: self-update; self-approve own admin claim; create invite; write role_log', async () => {
  await assertFails(updateDoc(doc(as(CASH), 'app_admins/' + CASH), { role: 'admin' }));
  await assertFails(approve(CASH, 'INVCASHCLAIM00000000', CASH, 'admin', { prevRole: 'cashier', merge: true }));
  await assertFails(newInvite(CASH));
  await assertFails(setDoc(doc(as(CASH), 'role_log/X'), { target: CASH, role: 'admin', prevRole: 'cashier', by: CASH, at: serverTimestamp(), targetName: 'x' }));
});
test('INV-D7 revoking/editing a super: other super, self, adding super:true', async () => {
  await assertFails(setRole(SUPER, SUPER2, 'member', 'admin'));
  await assertFails(setRole(SUPER, SUPER, 'member', 'admin'));
  await assertFails(setDoc(doc(as(SUPER), 'app_admins/' + ADMIN), { super: true }, { merge: true }));
});
test('INV-D8 super cannot grant a new person without an invite, nor with wrong role/target', async () => {
  await assertFails(setRole(SUPER, OTHER, 'admin', ''));
  await assertFails(approve(SUPER, 'INVCLAIMED0000000000', NEWB, 'admin'));     // invite says cashier
  await assertFails(approve(SUPER, 'INVCLAIMED0000000000', OTHER, 'cashier'));  // not the claimer
});
test('INV-D9 claim with typed name/picture, extra field, or for someone else', async () => {
  await assertFails(claim(NEWB, 'INVOPEN0000000000000', { claimName: 'ต้นกล้า' }));
  await assertFails(claim(NEWB, 'INVOPEN0000000000000', { claimPic: 'https://evil.example/x.png' }));
  await assertFails(claim(NEWB, 'INVOPEN0000000000000', { role: 'admin' }));
  await assertFails(claim(NEWB, 'INVOPEN0000000000000', { claimedBy: OTHER }));
});
test('INV-D10 hygiene: admin creates; 7-day expiry; role super; short code; list; delete; read others claim', async () => {
  await assertFails(newInvite(ADMIN));
  await assertFails(newInvite(SUPER, 'NEWINVITE00000000001', { expiresAt: inFuture(7 * 24 * H) }));
  await assertFails(newInvite(SUPER, 'NEWINVITE00000000002', { role: 'super' }));
  await assertFails(newInvite(SUPER, 'SHORT'));
  await assertFails(getDocs(collection(as(ADMIN), 'staff_invites')));
  await assertFails(getDocs(collection(as(NEWB), 'staff_invites')));
  await assertFails(deleteDoc(doc(as(SUPER), 'staff_invites/INVOPEN0000000000000')));
  await assertFails(getDoc(doc(as(OTHER), 'staff_invites/INVCLAIMED0000000000')));
});
test('INV-D11 audit: role_log not editable/deletable; app_admins not deletable', async () => {
  await assertSucceeds(approve(SUPER, 'INVCLAIMED0000000000', NEWB, 'cashier'));
  await assertFails(updateDoc(doc(as(SUPER), 'role_log/LOGINVCLA'), { role: 'admin' }));
  await assertFails(deleteDoc(doc(as(SUPER), 'role_log/LOGINVCLA')));
  await assertFails(deleteDoc(doc(as(SUPER), 'app_admins/' + NEWB)));
});
test('INV-D12 unauthenticated / non-LINE uid cannot read or claim', async () => {
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'staff_invites/INVOPEN0000000000000')));
  await assertFails(updateDoc(doc(env.authenticatedContext('anon1', { lname: 'x', lpic: PIC }).firestore(), 'staff_invites/INVOPEN0000000000000'),
    { status: 'claimed', claimedBy: 'anon1', claimedAt: serverTimestamp(), claimName: 'x', claimPic: PIC }));
});
test('INV-R1 regression: plain admin keeps powers, reads own doc only; super keeps admin powers', async () => {
  await assertSucceeds(getDoc(doc(as(ADMIN), 'pool_state/singleton')));
  await assertSucceeds(getDoc(doc(as(ADMIN), 'app_admins/' + ADMIN)));
  await assertFails(getDoc(doc(as(ADMIN), 'app_admins/' + CASH)));
  await assertSucceeds(getDoc(doc(as(SUPER), 'pool_state/singleton')));
});

/* ── 5.9 เพิ่มจากฉบับร่าง ── */
test('INV-D13 the web can never write "super": new grant, existing admin, own doc, cashier', async () => {
  const db = as(SUPER); const b = writeBatch(db);
  b.update(doc(db, 'staff_invites/INVCLAIMED0000000000'), { status: 'approved', approvedAt: serverTimestamp(), approvedCode: '4821' });
  b.set(doc(db, 'app_admins/' + NEWB), { role: 'cashier', super: true, label: 'x', grantedBy: SUPER, grantedAt: serverTimestamp(), prevRole: '', logId: 'LOGSUP', inviteId: 'INVCLAIMED0000000000' });
  b.set(doc(db, 'role_log/LOGSUP'), { target: NEWB, role: 'cashier', prevRole: '', by: SUPER, at: serverTimestamp(), targetName: 'x' });
  await assertFails(b.commit());
  for(const [who, target] of [[SUPER, CASH], [ADMIN, ADMIN], [CASH, CASH], [NEWB, NEWB]])
    await assertFails(setDoc(doc(as(who), 'app_admins/' + target), { super: true }, { merge: true }));
});
test('INV-D14 approve needs the whole batch: invite alone, or app_admins alone, is refused', async () => {
  const db = as(SUPER);
  await assertFails(updateDoc(doc(db, 'staff_invites/INVCLAIMED0000000000'), { status: 'approved', approvedAt: serverTimestamp(), approvedCode: '4821' }));
  await assertFails(setDoc(doc(db, 'app_admins/' + NEWB), { role: 'cashier', grantedBy: SUPER, grantedAt: serverTimestamp(), prevRole: '', logId: 'L1', inviteId: 'INVCLAIMED0000000000' }));
});
test('INV-R2 existing admins keep working and need no new field; audit records who granted what and when', async () => {
  await assertSucceeds(updateDoc(doc(as(ADMIN), 'payment_sessions/OPEN'), { players: [] }));
  await assertSucceeds(setDoc(doc(as(ADMIN), 'pool_state/singleton'), { transactions: [] }));
  await assertSucceeds(approve(SUPER, 'INVCLAIMED0000000000', NEWB, 'cashier'));
  const log = (await getDoc(doc(as(SUPER), 'role_log/LOGINVCLA'))).data();
  assert.deepEqual([log.by, log.target, log.role, log.prevRole, log.inviteId], [SUPER, NEWB, 'cashier', '', 'INVCLAIMED0000000000']);
  assert.ok(log.at.toMillis() > 0);
  await assertFails(getDoc(doc(as(ADMIN), 'role_log/LOGINVCLA')));
});

/* ── 5.9.0 fix round: เลขยืนยัน 4 หลัก + ข้อจำกัดเพิ่ม ── */
test('INV-F1 approve must carry the same 4-digit code the claimer wrote', async () => {
  for(const approvedCode of ['0000', '482', null]) await assertFails(approve(SUPER, 'INVCLAIMED0000000000', NEWB, 'cashier', { approvedCode }));
  await assertSucceeds(approve(SUPER, 'INVCLAIMED0000000000', NEWB, 'cashier'));
});
test('INV-F2 claim needs a 4-digit claimCode', async () => {
  for(const claimCode of ['', '12', '12345', 'abcd', 1234]) await assertFails(claim(NEWB, 'INVOPEN0000000000000', { claimCode }));
  await assertSucceeds(claim(NEWB, 'INVOPEN0000000000000', { claimCode: '0007' }));
});
test('INV-F3 empty or whitespace-only LINE name cannot claim', async () => {
  await assertFails(claim(NEWB, 'INVOPEN0000000000000', {}, ''));
  await assertFails(claim(NEWB, 'INVOPEN0000000000000', {}, '   '));
});
test('INV-F4 no super uid on the invite: create with createdBy, approve/cancel with an actor uid are refused', async () => {
  await assertFails(newInvite(SUPER, 'NEWINVITE00000000000', { createdBy: SUPER }));
  await assertFails(approve(SUPER, 'INVCLAIMED0000000000', NEWB, 'cashier', { inv: { approvedBy: SUPER } }));
  await assertFails(updateDoc(doc(as(SUPER), 'staff_invites/INVOPEN0000000000000'), { status: 'cancelled', cancelledBy: SUPER, cancelledAt: serverTimestamp() }));
});
test('INV-F5 invite id: 20-40 letters/digits only', async () => {
  for(const id of ['ABCDEFGHIJ123456789', 'ABCDEFGHIJ_1234567890', 'ABCDEFGHIJ-1234567890', 'A'.repeat(41)]) await assertFails(newInvite(SUPER, id));
  await assertSucceeds(newInvite(SUPER, 'aB3dE6gH9jK2mN5pQ8sT'));
});
test('INV-F6 role_log prevRole / targetName / inviteId cannot be made up', async () => {
  const go = log => approve(SUPER, 'INVCLAIMED0000000000', NEWB, 'cashier', { log });
  await assertFails(go({ prevRole: 'admin' }));
  await assertFails(go({ targetName: 'ต้นกล้า' }));
  await assertFails(go({ inviteId: 'INVOPEN0000000000000' }));
  await assertFails(setRole(SUPER, CASH, 'member', 'cashier', 'LOGSET', 'ต้นกล้า'));
  await assertFails(setRole(SUPER, CASH, 'member', 'admin'));
  await assertSucceeds(setRole(SUPER, CASH, 'member', 'cashier'));
});
test('INV-F7 long names (60, with emoji) still approve with a 30-character label', async () => {
  const name = '🍊'.repeat(10) + 'ก'.repeat(40);   // 60 หน่วย UTF-16 = เพดานที่ /api/auth ตัดให้
  await assertSucceeds(claim(NEWB, 'INVOPEN0000000000000', {}, name));
  await assertSucceeds(approve(SUPER, 'INVOPEN0000000000000', NEWB, 'cashier', { label: '🍊'.repeat(10) + 'ก'.repeat(10), log: { targetName: name } }));
});
