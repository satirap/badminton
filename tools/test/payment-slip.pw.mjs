// เทสต์ payment.html (5.5.0) ด้วย Playwright — ทุกอย่างจำลอง: สำเนา temp + fake Firebase + บล็อก network ภายนอกทั้งหมด
// ใช้: node tools/test/payment-slip.pw.mjs   (ต้องมี playwright + chromium ในเครื่อง)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const FAKE = fs.readFileSync(path.join(here, 'fake-firebase.js'), 'utf8');
const NAMES = JSON.parse(fs.readFileSync(path.join(repo, 'linebot/test/names-fixture.json'), 'utf8'));

/* ── สำเนา temp + static server ── */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pay-test-'));
for(const f of fs.readdirSync(repo)){
  if(/\.(html|png|jpe?g|svg)$/i.test(f)) fs.copyFileSync(path.join(repo, f), path.join(tmp, f));
}
const mime = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const f = path.join(tmp, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'payment.html');
  if(!f.startsWith(tmp) || !fs.existsSync(f)){ res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const blocked = [];           // ทุก request ที่ถูกบล็อก (นอก localhost)
const forbidden = [];         // request ที่ "พยายาม" ไปหา Firestore/Google API จริง → ต้องว่าง

/* ── ข้อมูลจำลอง (ชื่อสมมุติทั้งหมด) ── */
const NOW = Date.now();
const iso = n => { const d = new Date(NOW - n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const ts = ms => ({ __ts: ms });
const P = (name, x = {}) => ({ id: 'p_' + name, name, cash: false, transfer: false, ...x });
const SENDER = 'นางสาว ทดสอบ ใจดี';
const NKEY = 'n_004_' + NAMES.keys[0][1].n.replace('n_004_', '');           // n_004_<slipNorm(SENDER)>
const sess = (id, daysAgo, status, players, over = {}) => [id, {
  date: iso(daysAgo), dateDisplay: `วันที่ ${id}`, status, perPerson: 120, players,
  cashCount: players.filter(p => p.cash).length, transferCount: 0, createdAt: ts(NOW - daysAgo * 864e5), updatedAt: ts(NOW - daysAgo * 864e5), ...over }];
const slip = (id, over = {}) => [id, { transRef: id, amount: 120, senderName: SENDER, sendingBank: '004', verified: true, verifyError: '',
  receiverOk: true, providerDup: false, lineUserId: 'Utest', lineName: 'ชื่อไลน์', status: 'new', note: '', receivedAt: ts(NOW), transAt: ts(NOW), ...over }];
const obj = arr => Object.fromEntries(arr);
const CUR_OTHER = () => sess('CUR', 0, 'open', [P('เอกชัย'), P('โอ๊ต')], { priceOverride: 120, priceOverrideManual: true, memberEstimate: 2,
  courts: [{ name: '3', hours: 1 }], courtRate: 220, shuttlePrice: 75, shuttleCount: 0 });
const ALIAS = (names, extra = {}) => ({ [NKEY]: { names, label: SENDER, updatedAt: ts(NOW), ...extra } });

/* ── harness ── */
const results = [];
async function open(db, { auth = 'ok', errors = {}, admin = true } = {}){
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const dialogs = [];
  page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
  page.on('pageerror', e => { (page.__errs ||= []).push(String(e)); });
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if(u.hostname === '127.0.0.1') return route.continue();
    if(/gstatic\.com$/.test(u.hostname) && /\/firebasejs\//.test(u.pathname))
      return route.fulfill({ contentType: 'application/javascript', body: FAKE });
    if(/static\.line-scdn\.net$/.test(u.hostname))
      return route.fulfill({ contentType: 'application/javascript', body:
        'window.liff={init:()=>Promise.resolve(),isLoggedIn:()=>false,login(){},ready:Promise.resolve(),isInClient:()=>false,getContext:()=>null,isApiAvailable:()=>false};' });
    blocked.push(u.host);
    if(/(^|\.)googleapis\.com$/.test(u.hostname) && !/^fonts\./.test(u.hostname)) forbidden.push(route.request().url());
    return route.abort();
  });
  await page.addInitScript(({ db, auth, errors, admin }) => {
    window.__FAKE_DB = db; window.__FAKE_AUTH = auth; window.__FAKE_ERRORS = errors;
    try{ if(admin) sessionStorage.setItem('payment_admin_ok', '1'); localStorage.clear(); }catch(e){}
  }, { db, auth, errors, admin });
  await page.goto(base + '/payment.html');
  await page.waitForFunction(() => document.querySelector('#slip-banner') !== null && typeof session !== 'undefined' && session !== null);
  page.dialogs = dialogs;
  page.close2 = () => ctx.close();
  return page;
}
const writes = page => page.evaluate(() => window.__writes);
const wait = (page, fn, arg, timeout = 8000) => page.waitForFunction(fn, arg, { timeout });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const eq = (a, b, msg) => { const x = JSON.stringify(a), y = JSON.stringify(b); if(x !== y) throw new Error(`${msg || 'not equal'}\n   got:      ${x}\n   expected: ${y}`); };
const ok = (c, msg) => { if(!c) throw new Error(msg || 'assertion failed'); };
const txOn = (ws, p) => ws.filter(w => w.op === 'tx.update' && w.path === p);

async function test(name, fn){
  try{ await fn(); results.push([name, true]); console.log('PASS', name); }
  catch(e){ results.push([name, false]); console.log('FAIL', name, '\n  ', e.message); }
}

/* ════════ 1. สลิปโอนช้า → รอบที่จบแล้ว ติ๊กอัตโนมัติ ════════ */
await test('1 late slip -> completed session auto-ticked (field-level tx, no pool write)', async () => {
  const db = { payment_sessions: obj([sess('S1', 10, 'complete', [P('ฟ้าใส'), P('ปลาทู', { transfer: true })]), CUR_OTHER()]),
    slip_payments: obj([slip('T1')]), slip_aliases: ALIAS(['ฟ้าใส']) };
  const page = await open(db);
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/T1'));
  await sleep(300);
  const ws = await writes(page);
  const s1 = txOn(ws, 'payment_sessions/S1');
  eq(s1.length, 1, 'exactly one update of S1');
  eq(Object.keys(s1[0].data).sort(), ['lastWriterId', 'paidCount', 'players', 'transferAmount', 'transferCount', 'updatedAt'], 'only these keys');
  const fa = s1[0].data.players.find(p => p.name === 'ฟ้าใส');
  ok(fa.transfer === true && fa.cash === false && fa.slipRef === 'T1', 'ฟ้าใส ticked with slipRef');
  eq([s1[0].data.transferCount, s1[0].data.paidCount, s1[0].data.transferAmount], [2, 2, 240]);
  const sl = txOn(ws, 'slip_payments/T1')[0].data;
  eq([sl.status, sl.sessionIds, sl.sessionId, sl.appliedAuto], ['applied', ['S1'], 'S1', true]);
  eq(ws.filter(w => w.op === 'tx.update').length, 2, 'one transaction = slip + S1');
  ok(!ws.some(w => /pool_state/.test(w.path)), 'no pool_state write');
  // (แอปอาจ autosave รอบปัจจุบันเองตอน boot — ต้องไม่มีใครถูกติ๊กจากสลิปนี้)
  ok(ws.filter(w => w.path === 'payment_sessions/CUR').every(w => !(w.data.players || []).some(p => p.transfer || p.slipRef)), 'current session not ticked')
  await page.close2();
});

/* ════════ 2. ซ้ำสองรอบ → ไม่ auto · เลือกรอบ S2 เอง ════════ */
await test('2 ambiguous (unpaid in S1 and S2): no auto; pick S2 -> only S2 updated', async () => {
  const db = { payment_sessions: obj([sess('S1', 10, 'complete', [P('ฟ้าใส')]), sess('S2', 20, 'complete', [P('ฟ้าใส')]), CUR_OTHER()]),
    slip_payments: obj([slip('T2')]), slip_aliases: ALIAS(['ฟ้าใส']) };
  const page = await open(db);
  await wait(page, () => typeof _slipSessionsLoaded !== 'undefined' && _slipSessionsLoaded && _slips.length === 1);
  await sleep(1500);
  ok(!(await writes(page)).some(w => w.op === 'tx.update'), 'no auto-apply');
  await page.evaluate(() => openSlipModal());
  const html = await page.locator('#slip-modal-body').innerText();
  ok(html.includes('วันที่ S1') && html.includes('วันที่ S2'), 'both session headers shown');
  ok(html.includes('ผู้โอนนี้ค้างมากกว่า 1 รายการ'), 'ambiguity flag');
  await page.locator('.slip-sess[data-sid="S2"] .slip-chip', { hasText: 'ฟ้าใส' }).click();
  await page.locator('button[data-act="apply"]').click();
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/T2'));
  const ws = await writes(page);
  eq(txOn(ws, 'payment_sessions/S2').length, 1); eq(txOn(ws, 'payment_sessions/S1').length, 0);
  eq(txOn(ws, 'slip_payments/T2')[0].data.sessionIds, ['S2']);
  await page.close2();
});

/* ════════ 3. เงินสดรวม ════════ */
await test('3 cash deposit: flag + 💵 writes slip status cash + alias cashCollector only', async () => {
  const db = { payment_sessions: obj([sess('S1', 10, 'complete', [P('ฟ้าใส'), ...['ก1', 'ก2', 'ก3', 'ก4', 'ก5'].map(n => P(n, { cash: true }))]), CUR_OTHER()]),
    slip_payments: obj([slip('T3', { amount: 600 })]), slip_aliases: {} };
  const page = await open(db);
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded);
  await page.evaluate(() => openSlipModal());
  const html = await page.locator('#slip-modal-body').innerText();
  ok(html.includes('ยอดตรงกับเงินสดที่ติ๊กไว้ในรอบ'), 'cash-match flag');
  await page.evaluate(() => window.__writes.length = 0);
  await page.locator('button[data-act="cash"]').click();
  await wait(page, () => window.__writes.some(w => w.path.startsWith('slip_aliases/')));
  const ws = await writes(page);
  const sl = txOn(ws, 'slip_payments/T3')[0].data;
  eq(Object.keys(sl).sort(), ['cashMarkedAt', 'cashMarkedBy', 'cashSessionId', 'status']);
  eq([sl.status, sl.cashSessionId, sl.cashMarkedBy], ['cash', 'S1', 'fake-uid-1']);
  const al = ws.find(w => w.path.startsWith('slip_aliases/'));
  eq(al.path, 'slip_aliases/' + NKEY); eq(al.merge, true);
  eq(Object.keys(al.data).sort(), ['cashCollector', 'label', 'updatedAt']); eq(al.data.cashCollector, true);
  ok(!ws.some(w => w.path.startsWith('payment_sessions/')), 'no payment_sessions write');
  ok(!JSON.stringify(ws).includes('__arrayUnion'), 'no names learned');
  await page.close2();
});

/* ════════ 4. คนเก็บเงินสด → ไม่ auto ════════ */
await test('4 cash-collector alias + amount 120 + matching name -> no auto', async () => {
  const db = { payment_sessions: obj([sess('S1', 10, 'complete', [P('ฟ้าใส')]), CUR_OTHER()]),
    slip_payments: obj([slip('T4')]), slip_aliases: ALIAS(['ฟ้าใส'], { cashCollector: true }) };
  const page = await open(db);
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded && _slipAliasesLoaded);
  await sleep(1500);
  ok(!(await writes(page)).some(w => w.op === 'tx.update'), 'no auto');
  await page.evaluate(() => openSlipModal());
  ok((await page.locator('#slip-modal-body').innerText()).includes('เคยโอน "เงินสดรวม"'), 'flag shown');
  await page.close2();
});

/* ════════ 5. รอบปัจจุบัน ════════ */
await test('5 current open session: local tick + cloudSync set of payment_sessions/CUR', async () => {
  const cur = sess('CUR', 0, 'open', [P('ฟ้าใส'), P('เอกชัย')], { priceOverride: 120, priceOverrideManual: true, memberEstimate: 2,
    courts: [{ name: '3', hours: 1 }], courtRate: 220, shuttlePrice: 75, shuttleCount: 0 });
  const db = { payment_sessions: obj([cur]), slip_payments: obj([slip('T5')]), slip_aliases: ALIAS(['ฟ้าใส']) };
  const page = await open(db);
  await wait(page, () => window.__writes.some(w => w.op === 'set' && w.path === 'payment_sessions/CUR'));
  const ws = await writes(page);
  const sl = txOn(ws, 'slip_payments/T5')[0].data;
  eq([sl.status, sl.sessionId, sl.sessionIds], ['applied', 'CUR', ['CUR']]);
  ok(ws.filter(w => w.op === 'tx.update').length === 1, 'only the slip in the tx');
  const set = ws.filter(w => w.op === 'set' && w.path === 'payment_sessions/CUR').pop();
  ok(set.data.players.find(p => p.name === 'ฟ้าใส').transfer === true, 'synced player ticked');
  ok(await page.evaluate(() => session.players.find(p => p.name === 'ฟ้าใส').transfer === true), 'local tick');
  await page.close2();
});

/* ════════ 6. providerDup / 200404 ════════ */
await test('6 providerDup -> no auto + flag; verifyError 200404 -> flag', async () => {
  const db = { payment_sessions: obj([sess('S1', 10, 'complete', [P('ฟ้าใส')]), CUR_OTHER()]),
    slip_payments: obj([slip('T6a', { providerDup: true }), slip('T6b', { verified: false, verifyError: '200404', amount: 999 })]),
    slip_aliases: ALIAS(['ฟ้าใส']) };
  const page = await open(db);
  await wait(page, () => _slips.length === 2 && _slipSessionsLoaded && _slipAliasesLoaded);
  await sleep(1500);
  ok(!(await writes(page)).some(w => w.op === 'tx.update'), 'no auto');
  await page.evaluate(() => openSlipModal());
  const t = await page.locator('#slip-modal-body').innerText();
  ok(t.includes('เคยถูกตรวจแล้ว'), 'providerDup flag');
  ok(t.includes('ธนาคารยังไม่พบรายการตอนตรวจ'), '200404 flag');
  await page.close2();
});

/* ════════ 7. ยอดที่เลือกไม่ตรง ════════ */
await test('7 picked total != slip amount -> confirm dialog text', async () => {
  const db = { payment_sessions: obj([sess('S1', 10, 'complete', [P('ฟ้าใส'), P('โอ๊ต')]), CUR_OTHER()]),
    slip_payments: obj([slip('T7', { senderName: 'ไม่รู้จัก ผู้โอน' })]), slip_aliases: {} };
  const page = await open(db);
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded);
  await page.evaluate(() => openSlipModal());
  await page.locator('.slip-sess[data-sid="S1"] .slip-chip', { hasText: 'ฟ้าใส' }).click();
  await page.locator('.slip-sess[data-sid="S1"] .slip-chip', { hasText: 'โอ๊ต' }).click();
  await page.locator('button[data-act="apply"]').click();
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/T7'));
  ok(page.dialogs.some(m => m.includes('ยอดสลิป 120฿ แต่ที่เลือกรวม 240฿') && m.includes('ยืนยันตามที่เลือก?')), 'dialog: ' + JSON.stringify(page.dialogs));
  await page.close2();
});

/* ════════ 8. auth ════════ */
await test('8a auth fails -> page still boots and the list renders', async () => {
  const db = { payment_sessions: obj([CUR_OTHER()]), slip_payments: {}, slip_aliases: {} };
  const page = await open(db, { auth: 'fail' });
  await wait(page, () => document.querySelectorAll('#player-list-mini .player-list-item').length === 2);
  ok(!(page.__errs || []).length, 'no page errors: ' + (page.__errs || []));
  await page.close2();
});
await test('8b permission-denied on slip listener -> banner shows uid text', async () => {
  const db = { payment_sessions: obj([CUR_OTHER()]), slip_payments: {}, slip_aliases: {} };
  const page = await open(db, { errors: { slip_payments: 'permission-denied' } });
  await wait(page, () => document.getElementById('slip-perm').style.display === 'block');
  const t = await page.locator('#slip-perm').innerText();
  ok(t.includes('เครื่องนี้ยังไม่ได้ลงทะเบียน admin') && t.includes('fake-uid-1'), t);
  await page.close2();
});

/* ════════ 9. ล็อกบิล ════════ */
await test('9 bill lock: price fixed when member added / shuttle changed; surplus -> gongklang', async () => {
  const cur = sess('CUR', 0, 'open', [P('ก1'), P('ก2'), P('ก3')], { courts: [{ name: '3', hours: 2 }], courtRate: 220, shuttlePrice: 75, shuttleCount: 0,
    memberEstimate: 3, priceOverride: 0, priceOverrideManual: false });
  const page = await open({ payment_sessions: obj([cur]), slip_payments: {}, slip_aliases: {} });
  await wait(page, () => document.querySelectorAll('#player-list-mini .player-list-item').length === 3);
  await page.evaluate(() => window.__writes.length = 0);
  await page.evaluate(() => toggleBillLock());
  await page.evaluate(() => flushSyncNow());
  await wait(page, () => window.__writes.some(w => w.op === 'set' && w.path === 'payment_sessions/CUR'));
  const last = async () => (await writes(page)).filter(w => w.op === 'set' && w.path === 'payment_sessions/CUR').pop().data;
  const w1 = await last();
  ok(w1.billFinalAt && w1.priceOverrideManual === true, 'billFinalAt + manual written');
  eq([w1.perPerson, w1.gongklang], [150, 10]);
  await page.evaluate(() => { document.getElementById('new-member-name').value = 'สมาชิกใหม่'; addNewMember(); });
  await wait(page, () => window.__writes.filter(w => w.op === 'set' && w.path === 'payment_sessions/CUR').pop().data.players.length === 4);
  const w2 = await last();
  eq([w2.perPerson, w2.gongklang], [150, 160]);
  await page.evaluate(() => { const el = document.getElementById('shuttle-count'); el.value = '1'; onCostInputChange({ target: el }); flushSyncNow(); });
  await wait(page, () => window.__writes.filter(w => w.op === 'set' && w.path === 'payment_sessions/CUR').pop().data.shuttleCount === 1);
  const w3 = await last();
  eq(w3.perPerson, 150); ok(w3.billFinalAt && w3.priceOverrideManual === true, 'still locked');
  eq(w3.gongklang, 150 * 4 - (440 + 75));
  await page.close2();
});

/* ════════ 10. parser / play time / name keys ════════ */
await test('10 parser on real sign-up format + parsePlayTime + name keys equal Node fixtures', async () => {
  const FIXTURE = ['🗓️ วันที่ (4) มกราคม 70', '⏰ เวลา 11:00 - 13:00 น.', '📍 คอร์ท สนามสมมุติ สาย 1', 'คอร์ทที่',
    '💸 ค่าสนาม + ค่าลูก → หารเท่า [ปัดเศษเต็ม 10]', '⭐️ใช้ลูก ยี่ห้อสมมุติ', '1. ต้นกล้า อยากตีต้องได้ตี', '2.🍀 มะปราง',
    '3. บอยโบ้ + เพื่อน', '   มาสายนิดนึง', '4.', '5. ฟ้าใส', '6. จิ๊บจ๊อย (ตีไม่เก่งแต่ใจสู้ 555)', '7.ปลาทู', '8. 🐱 แมวส้ม',
    '9. เอกชัย', '10. โอ๊ต'].join('\n');
  const page = await open({ payment_sessions: {}, slip_payments: {}, slip_aliases: {} });
  const r = await page.evaluate(f => ({ names: parsePlayersFromText(f), time: parsePlayTime(f), none: parsePlayTime('ไม่มีเวลา'),
    bad: parsePlayTime('เวลา 25:00 - 13:00'), dot: parsePlayTime('เวลา 9.30-11.00'),
    norm: null }), FIXTURE);
  eq(r.names, ['ต้นกล้า อยากตีต้องได้ตี', '🍀 มะปราง', 'บอยโบ้ + เพื่อน', 'ฟ้าใส', 'จิ๊บจ๊อย (ตีไม่เก่งแต่ใจสู้ 555)', 'ปลาทู', '🐱 แมวส้ม', 'เอกชัย', 'โอ๊ต']);
  eq(r.time, { playStart: '11:00', playEnd: '13:00' }); eq(r.none, null); eq(r.bad, null); eq(r.dot, { playStart: '09:30', playEnd: '11:00' });
  const n = await page.evaluate(F => ({ norm: F.norm.map(([i]) => slipNorm(i)), keys: F.keys.map(([i]) => slipKeys(i)), nk: F.nameKeys.map(([i]) => slipNameKeys(i)) }), NAMES);
  eq(n.norm, NAMES.norm.map(x => x[1])); eq(n.keys, NAMES.keys.map(x => x[1])); eq(n.nk, NAMES.nameKeys.map(x => x[1]));
  // paste จริง → เก็บเวลาเล่นลง session
  await page.evaluate(f => { document.getElementById('paste-input').value = f; addPlayersFromPaste(); }, FIXTURE);
  eq(await page.evaluate(() => [session.playStart, session.playEnd]), ['11:00', '13:00']);
  await page.close2();
});

await test('11 no request ever reached Firestore/Google APIs (all outside network blocked)', async () => {
  eq(forbidden, [], 'forbidden requests');
});

await browser.close(); server.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter(r => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} passed · blocked outside hosts: ${[...new Set(blocked)].join(', ') || '-'}`);
process.exit(failed.length ? 1 : 0);
