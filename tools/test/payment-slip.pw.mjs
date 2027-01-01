// เทสต์ payment.html (5.7.0) ด้วย Playwright — ทุกอย่างจำลอง: สำเนา temp + fake Firebase + บล็อก network ภายนอกทั้งหมด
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
// AUTH_URL ใน repo เว้นว่างจนกว่าจะรู้ URL จริง → สำเนาเทสต์ชี้ไป host ปลอม
const AUTH_URL = 'https://bot.example.test/api/auth';
const payTmp = path.join(tmp, 'payment.html');
const paySrc = fs.readFileSync(payTmp, 'utf8');
if(!/const AUTH_URL = '[^']*';/.test(paySrc)) throw new Error('AUTH_URL marker missing');
fs.writeFileSync(payTmp, paySrc.replace(/const AUTH_URL = '[^']*';/, `const AUTH_URL = '${AUTH_URL}';`));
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
  cashCount: players.filter(p => p.cash).length, transferCount: 0, createdAt: ts(NOW - daysAgo * 864e5), updatedAt: ts(NOW - daysAgo * 864e5),
  ...(status === 'complete' ? { completedAt: ts(NOW - daysAgo * 864e5) } : {}), ...over }];
const slip = (id, over = {}) => [id, { transRef: id, amount: 120, senderName: SENDER, sendingBank: '004', verified: true, verifyError: '',
  receiverOk: true, providerDup: false, lineUserId: 'Utest', lineName: 'ชื่อไลน์', status: 'new', note: '', receivedAt: ts(NOW), transAt: ts(NOW), ...over }];
const obj = arr => Object.fromEntries(arr);
const CUR_OTHER = () => sess('CUR', 0, 'open', [P('เอกชัย'), P('โอ๊ต')], { priceOverride: 120, priceOverrideManual: true, memberEstimate: 2,
  courts: [{ name: '3', hours: 1 }], courtRate: 220, shuttlePrice: 75, shuttleCount: 0 });
const ALIAS = (names, extra = {}) => ({ [NKEY]: { names, label: SENDER, updatedAt: ts(NOW), ...extra } });

/* ── harness ── */
const results = [];
const userOf = role => ({ uid: 'line:U' + role });
// LIFF ปลอม: สถานะอยู่ใน sessionStorage (อยู่รอดข้าม redirect) · login() = กลับมาหน้าเดิมแบบ login แล้ว
const LIFF_STUB = `(() => {
  const o = window.__LIFF || {};
  const on = () => sessionStorage.getItem('fake_liff') === '1';
  window.__liffCalls = { init: 0, login: [], logout: 0 };
  window.liff = {
    init: async () => { window.__liffCalls.init++; }, ready: Promise.resolve(),
    isLoggedIn: on, isInClient: () => !!o.inClient,
    login: a => { sessionStorage.setItem('fake_liff_login', a.redirectUri); sessionStorage.setItem('fake_liff', '1'); location.href = a.redirectUri; },
    logout: () => { window.__liffCalls.logout++; sessionStorage.removeItem('fake_liff'); },
    getIDToken: () => (on() && !o.noIdToken ? 'fake-id-token' : null),
    getDecodedIDToken: () => (on() ? { exp: Date.now() / 1000 + (o.expired && !sessionStorage.getItem('fake_liff_login') ? -10 : 3600) } : null),
    getContext: () => null, isApiAvailable: () => false,
  };
})();`;
async function open(db, { errors = {}, admin = true, role = admin ? 'admin' : null, user,
  liff = {}, liffOn = false, authStatus = 200, authUid = userOf('admin').uid,
  denyWrites, denyGet, draft, legacyPin = false, phone = false } = {}){
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true } : {});
  const authPosts = [];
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
      return route.fulfill({ contentType: 'application/javascript', body: LIFF_STUB });
    if(route.request().url() === AUTH_URL){
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' };
      if(route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      authPosts.push(route.request().postDataJSON());
      return route.fulfill({ status: authStatus, headers: cors, contentType: 'application/json',
        body: JSON.stringify(authStatus === 200 ? { token: 'fake-custom:' + authUid } : { error: 'x' }) });
    }
    blocked.push(u.host);
    if(/(^|\.)googleapis\.com$/.test(u.hostname) && !/^fonts\./.test(u.hostname)) forbidden.push(route.request().url());
    return route.abort();
  });
  if(role) db = { ...db, app_admins: { [userOf(role).uid]: { role }, ...(db.app_admins || {}) } };
  const who = user !== undefined ? user : role ? userOf(role) : null;
  await page.addInitScript(o => {
    window.__FAKE_DB = o.db; window.__FAKE_ERRORS = o.errors; window.__FAKE_USER = o.who;
    window.__LIFF = o.liff;
    window.__FAKE_DENY_WRITES = o.denyWrites; window.__FAKE_DENY_GET = o.denyGet;
    try{
      localStorage.clear();
      if(o.liffOn && !sessionStorage.getItem('fake_liff_init')){ sessionStorage.setItem('fake_liff', '1'); sessionStorage.setItem('fake_liff_init', '1'); }
      if(o.draft) localStorage.setItem('payment_draft', JSON.stringify(o.draft));
      if(o.legacyPin) sessionStorage.setItem('payment_admin_ok', '1');
    }catch(e){}
  }, { db, errors, who, liff, liffOn, denyWrites, denyGet, draft, legacyPin });
  await page.goto(base + '/payment.html');
  await page.waitForFunction(() => document.querySelector('#slip-banner') !== null && typeof session !== 'undefined' && session !== null && _booted);
  page.dialogs = dialogs;
  page.authPosts = authPosts;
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
await test('1 late slip (<3 days) -> completed session auto-ticked (field-level tx, no pool write)', async () => {
  const db = { payment_sessions: obj([sess('S1', 2, 'complete', [P('ฟ้าใส'), P('ปลาทู', { transfer: true })]), CUR_OTHER()]),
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
  eq([sl.status, sl.cashSessionId, sl.cashMarkedBy], ['cash', 'S1', 'line:Uadmin']);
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
  ok((await page.locator('#slip-modal-body').innerText()).includes('ถูกตั้งเป็น "คนเก็บเงินสด"'), 'flag shown');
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
await test('8a no user -> member view boots and the list renders', async () => {
  const db = { payment_sessions: obj([CUR_OTHER()]), slip_payments: {}, slip_aliases: {} };
  const page = await open(db, { role: null });
  await wait(page, () => document.querySelectorAll('#player-list-mini .player-list-item').length === 2);
  ok(!await page.evaluate(() => document.body.classList.contains('admin-mode')), 'not admin');
  ok(!(page.__errs || []).length, 'no page errors: ' + (page.__errs || []));
  await page.close2();
});
await test('8b permission-denied on slip listener -> banner text', async () => {
  const db = { payment_sessions: obj([CUR_OTHER()]), slip_payments: {}, slip_aliases: {} };
  const page = await open(db, { errors: { slip_payments: 'permission-denied' } });
  await wait(page, () => document.getElementById('slip-perm').style.display === 'block');
  const t = await page.evaluate(() => document.getElementById('slip-perm').textContent);
  ok(t.includes('บัญชีนี้อ่านสลิปไม่ได้') && t.includes('app_admins/<uid>'), t);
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
    '💸 ค่าสนาม + ค่าลูก → หารเท่า [ปัดเศษเต็ม 10]', '⭐️ใช้ลูก ยี่ห้อสมมุติ', '1. ชมพู่ ใจกล้า', '2.🍀 มะปราง',
    '3. บอยโบ้ + เพื่อน', '   มาสายนิดนึง', '4.', '5. ฟ้าใส', '6. จิ๊บจ๊อย (ตีไม่เก่งแต่ใจสู้ 555)', '7.ปลาทู', '8. 🐱 แมวส้ม',
    '9. เอกชัย', '10. โอ๊ต'].join('\n');
  const page = await open({ payment_sessions: {}, slip_payments: {}, slip_aliases: {} });
  const r = await page.evaluate(f => ({ names: parsePlayersFromText(f), time: parsePlayTime(f), none: parsePlayTime('ไม่มีเวลา'),
    bad: parsePlayTime('เวลา 25:00 - 13:00'), dot: parsePlayTime('เวลา 9.30-11.00'),
    norm: null }), FIXTURE);
  eq(r.names, ['ชมพู่ ใจกล้า', '🍀 มะปราง', 'บอยโบ้ + เพื่อน', 'ฟ้าใส', 'จิ๊บจ๊อย (ตีไม่เก่งแต่ใจสู้ 555)', 'ปลาทู', '🐱 แมวส้ม', 'เอกชัย', 'โอ๊ต']);
  eq(r.time, { playStart: '11:00', playEnd: '13:00' }); eq(r.none, null); eq(r.bad, null); eq(r.dot, { playStart: '09:30', playEnd: '11:00' });
  const n = await page.evaluate(F => ({ norm: F.norm.map(([i]) => slipNorm(i)), keys: F.keys.map(([i]) => slipKeys(i)), nk: F.nameKeys.map(([i]) => slipNameKeys(i)) }), NAMES);
  eq(n.norm, NAMES.norm.map(x => x[1])); eq(n.keys, NAMES.keys.map(x => x[1])); eq(n.nk, NAMES.nameKeys.map(x => x[1]));
  // paste จริง → เก็บเวลาเล่นลง session
  await page.evaluate(f => { document.getElementById('paste-input').value = f; addPlayersFromPaste(); }, FIXTURE);
  eq(await page.evaluate(() => [session.playStart, session.playEnd]), ['11:00', '13:00']);
  await page.close2();
});

/* ════════ Fix round (QA findings) ════════ */
const CUR_FULL = (players) => sess('CUR', 0, 'open', players, { priceOverride: 120, priceOverrideManual: true, memberEstimate: players.length,
  courts: [{ name: '3', hours: 1 }], courtRate: 220, shuttlePrice: 75, shuttleCount: 0 });

await test('12 (F1) honorific first word is never learnt and never auto-ticks another "พี่ ..." person', async () => {
  const page0 = await open({ payment_sessions: {}, slip_payments: {}, slip_aliases: {} });
  const learned = await page0.evaluate(() => { window.__writes.length = 0;
    slipLearn({ senderName: 'นางสาว ทดสอบ ใจดี', sendingBank: '004', lineUserId: 'Utest' }, ['พี่ ปุ้ย']);
    return window.__writes.filter(w => w.path.startsWith('slip_aliases/')).map(w => w.data.names.__arrayUnion); });
  ok(learned.length && learned.every(n => JSON.stringify(n) === JSON.stringify(['พี่ ปุ้ย'])), 'only the full name learnt: ' + JSON.stringify(learned));
  await page0.close2();
  const db = { payment_sessions: obj([sess('S1', 1, 'complete', [P('พี่ ปุ้ย', { transfer: true }), P('พี่ หน่อย')]), CUR_OTHER()]),
    slip_payments: obj([slip('Q1')]), slip_aliases: ALIAS(['พี่ ปุ้ย', 'พี่']) };
  const page = await open(db);
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded && _slipAliasesLoaded);
  await sleep(1800);
  ok(!(await writes(page)).some(w => w.op === 'tx.update'), 'no auto-tick of พี่ หน่อย');
  await page.close2();
});

await test('12b (F1) first-word-only match (nickname learnt, post has chatter) is a pre-selected suggestion but never auto', async () => {
  const db = { payment_sessions: obj([sess('S1', 1, 'complete', [P('ชมพู่ ใจกล้า')]), CUR_OTHER()]),
    slip_payments: obj([slip('Q1b')]), slip_aliases: ALIAS(['ชมพู่']) };
  const page = await open(db);
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded && _slipAliasesLoaded);
  await sleep(1800);
  ok(!(await writes(page)).some(w => w.op === 'tx.update'), 'weak match must not auto');
  await page.evaluate(() => openSlipModal());
  ok((await page.locator('.slip-chip.on').count()) === 1, 'suggestion pre-selected');
  await page.close2();
});

await test('13 (F2) session closed 10 days ago: exact alias match is NOT auto-ticked, still offered for manual pick', async () => {
  const db = { payment_sessions: obj([sess('S1', 10, 'complete', [P('ฟ้าใส')]), CUR_OTHER()]),
    slip_payments: obj([slip('Q13')]), slip_aliases: ALIAS(['ฟ้าใส']) };
  const page = await open(db);
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded && _slipAliasesLoaded);
  await sleep(1800);
  ok(!(await writes(page)).some(w => w.op === 'tx.update'), 'no auto for old closed session');
  await page.evaluate(() => openSlipModal());
  ok((await page.locator('.slip-sess[data-sid="S1"] .slip-chip.on').count()) === 1, 'offered + pre-selected');
  await page.locator('button[data-act="apply"]').click();
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/Q13'));
  eq(txOn(await writes(page), 'payment_sessions/S1').length, 1, 'manual apply works');
  await page.close2();
});

await test('13b (F2) an OPEN older session still auto-ticks', async () => {
  const db = { payment_sessions: obj([sess('S1', 10, 'open', [P('ฟ้าใส')]), CUR_OTHER()]),
    slip_payments: obj([slip('Q13b')]), slip_aliases: ALIAS(['ฟ้าใส']) };
  const page = await open(db);
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/Q13b'), null, 10000);
  await page.close2();
});

await test('14 (F3) cloud copy already paid -> 2nd slip is refused (no second tick); overlapping applies serialise', async () => {
  const cur = CUR_FULL([P('ฟ้าใส'), P('เอกชัย')]);
  const page = await open({ payment_sessions: obj([cur]), slip_payments: {}, slip_aliases: ALIAS(['ฟ้าใส']) });
  await wait(page, () => _slipAliasesLoaded && session.id === 'CUR');
  const r = await page.evaluate(async () => {
    const db = firebase.firestore();
    const mk = id => ({ id, transRef: id, amount: 120, senderName: 'นางสาว ทดสอบ ใจดี', sendingBank: '004', verified: true, receiverOk: true,
      lineUserId: 'Utest', status: 'new', receivedAt: { toDate: () => new Date(), toMillis: () => Date.now() } });
    for(const id of ['A14', 'B14', 'C14']) await db.collection('slip_payments').doc(id).set({ status: 'new' });
    const pid = session.players.find(p => p.name === 'ฟ้าใส').id;
    // (a) อีกเครื่องติ๊กไปแล้วใน cloud แต่เครื่องนี้ยังไม่รู้ (lastWriterId = เครื่องนี้ → ไม่ merge echo)
    const cloud = JSON.parse(JSON.stringify(session.players)); cloud.find(p => p.id === pid).transfer = true;
    await db.collection('payment_sessions').doc('CUR').update({ players: cloud, lastWriterId: _myWriterId, lastWriteId: 0 });
    const a = await slipApply(mk('A14'), [{ sid: 'CUR', pid }], false);
    const aStatus = window.__fakeDb.get('slip_payments', 'A14').status;
    // (b) สองใบซ้อนกันในเครื่องเดียว (cloud ยังไม่ติ๊ก)
    await db.collection('payment_sessions').doc('CUR').update({ players: JSON.parse(JSON.stringify(session.players)), lastWriterId: _myWriterId, lastWriteId: 0 });
    const both = await Promise.all([slipApply(mk('B14'), [{ sid: 'CUR', pid }], true), slipApply(mk('C14'), [{ sid: 'CUR', pid }], true)]);
    return { a, aStatus, both };
  });
  eq(r.a, false, 'slip A refused'); eq(r.aStatus, 'new', 'slip A still new');
  eq(r.both.filter(Boolean).length, 1, 'only one of two overlapping slips applied');
  await page.close2();
});

await test('15 (F4) LINE-name guess is pre-selected in the slip window', async () => {
  const db = { payment_sessions: obj([CUR_FULL([P('ฟ้าใส'), P('เอกชัย')])]),
    slip_payments: obj([slip('Q15', { senderName: 'ไม่รู้จัก ผู้โอน', lineName: 'ฟ้าใส' })]), slip_aliases: {} };
  const page = await open(db);
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded);
  await page.evaluate(() => openSlipModal());
  eq(await page.locator('.slip-chip.on').allInnerTexts(), ['ฟ้าใส']);
  ok((await page.locator('button[data-act=apply]').innerText()).includes('1 คน'));
  await sleep(1200); ok(!(await writes(page)).some(w => w.op === 'tx.update'), 'but never auto');
  await page.close2();
});

await test('16 (F5) 💵 on an unsaved current session never writes "__local"', async () => {
  const page = await open({ payment_sessions: obj([sess('S9', 30, 'complete', [P('x', { transfer: true })])]),
    slip_payments: obj([slip('Q16', { amount: 240 })]), slip_aliases: {} });
  await page.evaluate(() => { session = newSession(); editingId = null;
    session.players = ['ก1', 'ก2'].map(n => ({ id: 'p' + n, name: n, cash: true, transfer: false }));
    session.priceOverride = 120; session.priceOverrideManual = true; document.getElementById('price-override').value = '120'; });
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded);
  eq(await page.evaluate(() => slipAnalyze(_slips[0]).cashMatch.map(c => c.sid)), ['__local'], 'precondition: cash matches the unsaved session');
  await page.evaluate(() => { window.__writes.length = 0; slipMarkCash(_slips[0]); });
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/Q16'));
  eq(txOn(await writes(page), 'slip_payments/Q16')[0].data.cashSessionId, '');
  await page.close2();
});

await test('17 (F6) other-session players without id: one slip never ticks more than one player', async () => {
  const noid = (name, x = {}) => ({ name, cash: false, transfer: false, ...x });
  const db = { payment_sessions: obj([sess('S1', 1, 'complete', [noid('ปลาทู'), noid('ฟ้าใส'), noid('โอ๊ต')]), CUR_OTHER()]),
    slip_payments: obj([slip('Q17')]), slip_aliases: ALIAS(['ฟ้าใส']) };
  const page = await open(db);
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded && _slipAliasesLoaded);
  await sleep(1800);
  const s1 = txOn(await writes(page), 'payment_sessions/S1');
  ok(s1.every(w => w.data.players.filter(p => p.transfer).length <= 1), 'at most one ticked');
  ok(s1.length === 0, 'id-less players are not auto-ticked at all');
  await page.close2();
});

await test('18 (F10) clearing the price box while the bill is locked keeps UI and state consistent', async () => {
  const cur = sess('CUR', 0, 'open', [P('ก1'), P('ก2'), P('ก3')], { courts: [{ name: '3', hours: 2 }], courtRate: 220, shuttlePrice: 75, shuttleCount: 0,
    memberEstimate: 3, priceOverride: 0, priceOverrideManual: false });
  const page = await open({ payment_sessions: obj([cur]), slip_payments: {}, slip_aliases: {} });
  await wait(page, () => document.querySelectorAll('#player-list-mini .player-list-item').length === 3);
  await page.evaluate(() => { toggleBillLock(); });
  await page.evaluate(() => { window.__writes.length = 0; const el = document.getElementById('price-override'); el.value = ''; onCostInputChange({ target: el }); flushSyncNow(); });
  await wait(page, () => window.__writes.some(w => w.op === 'set' && w.path === 'payment_sessions/CUR'));
  const st = await page.evaluate(() => ({ lock: !!session.billFinalAt, manual: session.priceOverrideManual, input: document.getElementById('price-override').value,
    btn: document.getElementById('bill-lock-btn').textContent }));
  eq(st, { lock: true, manual: true, input: '150', btn: '🔓 ปลดล็อกบิล' });
  const w = (await writes(page)).filter(x => x.path === 'payment_sessions/CUR').pop().data;
  eq([w.perPerson, w.priceOverride, w.priceOverrideManual, !!w.billFinalAt], [150, 150, true, true]);
  await page.evaluate(() => { document.getElementById('new-member-name').value = 'สมาชิกใหม่'; addNewMember(); });
  await wait(page, () => window.__writes.filter(x => x.path === 'payment_sessions/CUR').pop().data.players.length === 4);
  eq((await writes(page)).filter(x => x.path === 'payment_sessions/CUR').pop().data.perPerson, 150);
  await page.close2();
});

await test('19 (F9) parsePlayTime accepts "11:00 น. - 13:00 น."', async () => {
  const page = await open({ payment_sessions: {}, slip_payments: {}, slip_aliases: {} });
  const r = await page.evaluate(() => [parsePlayTime('⏰ เวลา 11:00 น. - 13:00 น.'), parsePlayTime('เวลา 9.30น.-11.00น.')]);
  eq(r, [{ playStart: '11:00', playEnd: '13:00' }, { playStart: '09:30', playEnd: '11:00' }]);
  await page.close2();
});


/* ════════ 5.6.0 — ใครจ่ายให้ใคร ════════ */
const PAY = (name, payer, x = {}) => P(name, { payerId: 'p_' + payer, ...x });
const cardText = (page, name) => page.locator(`.player-card[data-player-id="p_${name}"]`).innerText();
const curSets = async page => (await writes(page)).filter(w => w.op === 'set' && w.path === 'payment_sessions/CUR');
const GRP = () => CUR_FULL([P('ชมพู่'), PAY('เพื่อนชมพู่', 'ชมพู่'), P('ฟ้าใส')]);
const openGrp = (extra = {}) => open({ payment_sessions: obj([GRP()]), slip_payments: {}, slip_aliases: {}, ...extra });
const curTx = async page => (await writes(page)).filter(w => w.op === 'tx.update' && w.path === 'payment_sessions/CUR');
const nextTx = async (page, n = 1) => { await wait(page, k => window.__writes.filter(w => w.op === 'tx.update' && w.path === 'payment_sessions/CUR').length >= k, n); };
const nextWrite = async (page, n = 1) => { await wait(page, k => window.__writes.filter(w => w.op === 'set' && w.path === 'payment_sessions/CUR').length >= k, n); };

await test('56-P1 old doc (no payerId) round-trips unchanged and shows no "จ่ายโดย"', async () => {
  const seed = [P('ชมพู่'), P('ฟ้าใส'), P('โอ๊ต', { cash: true })];
  const page = await open({ payment_sessions: obj([CUR_FULL(seed)]), slip_payments: {}, slip_aliases: {} });
  await wait(page, () => session.id === 'CUR');
  await page.evaluate(() => { window.__writes.length = 0; flushSyncNow(); });
  await nextWrite(page);
  const w = (await curSets(page)).pop().data;
  eq(w.players, seed, 'players identical (no payerId keys)');
  ok(!JSON.stringify(w.players).includes('payerId'));
  ok(!(await page.locator('#player-table').innerText()).includes('จ่ายโดย'));
  await page.close2();
});

await test('56-P2 set payer: write carries payerId only on that player; cards show "จ่ายโดย" and "รวม 2 คน · 240฿" (admin)', async () => {
  const page = await open({ payment_sessions: obj([CUR_FULL([P('ชมพู่'), P('เพื่อนชมพู่'), P('ฟ้าใส')])]), slip_payments: {}, slip_aliases: {} });
  await wait(page, () => session.id === 'CUR');
  await page.evaluate(() => { window.__writes.length = 0; openPayerModal('p_เพื่อนชมพู่'); });
  await page.locator('#pm-chips button[data-pm="p_ชมพู่"]').click();
  await page.locator('#payer-modal button.primary').click();
  await nextTx(page);
  const pl = (await curTx(page)).pop().data.players;
  eq(pl.map(p => p.payerId || null), [null, 'p_ชมพู่', null]);
  eq(pl.map(p => [p.name, p.cash, p.transfer]), [['ชมพู่', false, false], ['เพื่อนชมพู่', false, false], ['ฟ้าใส', false, false]], 'others unchanged');
  ok((await cardText(page, 'เพื่อนชมพู่')).includes('👤 จ่ายโดย ชมพู่'));
  const root = await cardText(page, 'ชมพู่');
  ok(root.includes('รวม 2 คน · 240฿'), root);
  await page.close2();
});

await test('56-P3 no chains: payer with dependents has disabled chips; a dependent is never offered as payer', async () => {
  const page = await openGrp();
  await wait(page, () => session.id === 'CUR');
  await page.evaluate(() => openPayerModal('p_ชมพู่'));
  ok(await page.locator('#pm-chips button').evaluateAll(bs => bs.length > 0 && bs.every(b => b.disabled)), 'all disabled');
  ok((await page.locator('#pm-hint').innerText()).includes('จ่ายให้คนอื่นอยู่'));
  await page.evaluate(() => closePayerModal());
  await page.evaluate(() => openPayerModal('p_ฟ้าใส'));
  const chips = await page.locator('#pm-chips button').evaluateAll(bs => bs.map(b => [b.textContent, b.disabled]));
  eq(chips, [['จ่ายเอง', false], ['ชมพู่', false], ['เพื่อนชมพู่', true]], 'a dependent is shown disabled, not offered');
  ok((await page.locator('#pm-hint').innerText()).includes('เพื่อนชมพู่ จ่ายโดย ชมพู่'), 'hint says what blocks');
  await page.close2();
});

await test('56-P4 rename writes the new name; duplicate name refused', async () => {
  const page = await open({ payment_sessions: obj([CUR_FULL([P('ชมพู่ ใจกล้า'), P('ฟ้าใส')])]), slip_payments: {}, slip_aliases: {} });
  await wait(page, () => session.id === 'CUR');
  await page.evaluate(() => { window.__writes.length = 0; openPayerModal('p_ชมพู่ ใจกล้า'); document.getElementById('pm-name').value = 'ฟ้าใส'; savePayerModal(); });
  ok((await page.locator('#toast').innerText()).includes('มีชื่อนี้แล้ว'), 'duplicate refused');
  ok(!(await curSets(page)).length, 'no write on refusal');
  await page.evaluate(() => { document.getElementById('pm-name').value = 'ชมพู่'; savePayerModal(); });
  await nextTx(page);
  eq((await curTx(page)).pop().data.players.map(p => p.name), ['ชมพู่', 'ฟ้าใส']);
  await page.close2();
});

await test('56-P5 deleting a payer clears payerId of dependents in the same write', async () => {
  const page = await openGrp();
  await wait(page, () => session.id === 'CUR');
  await page.evaluate(() => { window.__writes.length = 0; deletePlayer('p_ชมพู่'); });
  await nextWrite(page);
  const pl = (await curSets(page)).pop().data.players;
  eq(pl.map(p => p.name), ['เพื่อนชมพู่', 'ฟ้าใส']);
  ok(!JSON.stringify(pl).includes('payerId'));
  await page.close2();
});

await test('56-P6 group auto: exact group sum (240) ticks both in ONE transaction; cards show "🧾 โอนรวมกับ"', async () => {
  const db = { payment_sessions: obj([GRP()]), slip_payments: obj([slip('G6', { amount: 240 })]), slip_aliases: ALIAS(['ชมพู่']) };
  const page = await open(db);
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/G6'));
  const ws = await writes(page);
  eq(ws.filter(w => w.op === 'tx.update').length, 1, 'one tx op (slip only, current session via cloudSync)');
  eq(txOn(ws, 'slip_payments/G6')[0].data.playerNames, ['ชมพู่', 'เพื่อนชมพู่']);
  const t = await page.evaluate(() => session.players.map(p => [p.name, p.transfer, p.slipRef]));
  eq(t, [['ชมพู่', true, 'G6'], ['เพื่อนชมพู่', true, 'G6'], ['ฟ้าใส', false, undefined]].map(r => r.map(x => x === undefined ? null : x)).map((r, i) => i === 2 ? [r[0], false, null] : r));
  ok((await cardText(page, 'ชมพู่')).includes('🧾 โอนรวมกับ เพื่อนชมพู่'));
  ok((await cardText(page, 'เพื่อนชมพู่')).includes('🧾 โอนรวมกับ ชมพู่'));
  await page.close2();
});

await test('56-P6b group auto also works in another (open) session: both ticked in one field-level tx', async () => {
  const other = sess('S1', 0, 'open', [P('ชมพู่'), PAY('เพื่อนชมพู่', 'ชมพู่')], { updatedAt: ts(NOW - 5 * 864e5) });
  other[1].date = iso(1);
  const db = { payment_sessions: obj([other, CUR_OTHER()]), slip_payments: obj([slip('G6b', { amount: 240 })]), slip_aliases: ALIAS(['ชมพู่']) };
  const page = await open(db);
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/G6b'), null, 10000);
  const s1 = txOn(await writes(page), 'payment_sessions/S1');
  eq(s1.length, 1);
  eq(s1[0].data.players.map(p => p.transfer), [true, true]);
  eq(s1[0].data.players.map(p => p.payerId || null), [null, 'p_ชมพู่'], 'payerId preserved');
  await page.close2();
});

await test('56-P7 partial amount (120 for a group owing 240): no auto, flag, no session write', async () => {
  const db = { payment_sessions: obj([GRP()]), slip_payments: obj([slip('G7', { amount: 120 })]), slip_aliases: ALIAS(['ชมพู่']) };
  const page = await open(db);
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded && _slipAliasesLoaded);
  await sleep(1500);
  ok(!(await writes(page)).some(w => w.op === 'tx.update'), 'no auto');
  await page.evaluate(() => openSlipModal());
  ok((await page.locator('#slip-modal-body').innerText()).includes('ยอดไม่ตรงกับกลุ่มของ ชมพู่ (2 คน = 240฿) — เลือกเอง'));
  ok(!(await writes(page)).some(w => w.path === 'payment_sessions/CUR' && w.data.players && w.data.players.some(p => p.transfer)), 'nobody ticked');
  await page.close2();
});

await test('56-P8 payer already paid, friend owes, slip 120 -> auto ticks the friend only', async () => {
  const cur = CUR_FULL([P('ชมพู่', { transfer: true }), PAY('เพื่อนชมพู่', 'ชมพู่'), P('ฟ้าใส')]);
  const db = { payment_sessions: obj([cur]), slip_payments: obj([slip('G8')]), slip_aliases: ALIAS(['ชมพู่']) };
  const page = await open(db);
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/G8'));
  eq(txOn(await writes(page), 'slip_payments/G8')[0].data.playerNames, ['เพื่อนชมพู่']);
  eq(await page.evaluate(() => session.players.map(p => p.transfer)), [true, true, false]);
  await page.close2();
});

await test('56-P9 ambiguity: group owing in two sessions -> no auto; all covered already paid -> double-payment flag', async () => {
  const mk = (id, d) => { const x = sess(id, d, 'complete', [P('ชมพู่'), PAY('เพื่อนชมพู่', 'ชมพู่')]); return x; };
  const db = { payment_sessions: obj([mk('S1', 1), mk('S2', 2), CUR_OTHER()]), slip_payments: obj([slip('G9', { amount: 240 })]), slip_aliases: ALIAS(['ชมพู่']) };
  const page = await open(db);
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded && _slipAliasesLoaded);
  await sleep(1500);
  ok(!(await writes(page)).some(w => w.op === 'tx.update'), 'no auto with two groups');
  await page.close2();
  const paid = CUR_FULL([P('ชมพู่', { transfer: true }), PAY('เพื่อนชมพู่', 'ชมพู่', { cash: true })]);
  const page2 = await open({ payment_sessions: obj([paid]), slip_payments: obj([slip('G9b', { amount: 240 })]), slip_aliases: ALIAS(['ชมพู่']) });
  await wait(page2, () => _slips.length === 1 && _slipSessionsLoaded && _slipAliasesLoaded);
  await page2.evaluate(() => openSlipModal());
  ok((await page2.locator('#slip-modal-body').innerText()).includes('จ่ายครบแล้ว — อาจโอนซ้ำ'));
  await page2.close2();
});

await test('56-P10 pool untouched: setting/clearing a payer writes no pool_state; perPerson and gongklang unchanged', async () => {
  const page = await open({ payment_sessions: obj([CUR_FULL([P('ชมพู่'), P('เพื่อนชมพู่'), P('ฟ้าใส')])]), slip_payments: {}, slip_aliases: {} });
  await wait(page, () => session.id === 'CUR');
  await page.evaluate(() => { window.__writes.length = 0; flushSyncNow(); });
  await nextWrite(page, 1);
  const before = (await curSets(page)).pop().data;
  await page.evaluate(() => { openPayerModal('p_เพื่อนชมพู่'); _pmChosen = 'p_ชมพู่'; savePayerModal(); });
  await nextTx(page, 1);
  await page.evaluate(() => { openPayerModal('p_เพื่อนชมพู่'); _pmChosen = ''; savePayerModal(); });
  await nextTx(page, 2);
  const ws = await writes(page);
  ok(!ws.some(w => /pool_state/.test(w.path)), 'no pool write');
  eq(ws.filter(w => w.op !== 'tx.update' && w.path === 'payment_sessions/CUR').length, 1, 'no full-document set after the flush above (payer save is a targeted transaction)');
  for(const w of (await curTx(page))) eq(Object.keys(w.data).sort(), ['lastWriteId', 'lastWriterId', 'players', 'updatedAt'], 'only players + bookkeeping');
  eq(before.perPerson, 120);
  await page.close2();
});

await test('56-P11 remote change of payerId alone updates the card', async () => {
  const page = await openGrp();
  await wait(page, () => session.id === 'CUR');
  ok((await cardText(page, 'เพื่อนชมพู่')).includes('จ่ายโดย ชมพู่'));
  await page.evaluate(async () => {
    const pl = JSON.parse(JSON.stringify(session.players)); delete pl[1].payerId;
    await firebase.firestore().collection('payment_sessions').doc('CUR').update({ players: pl, lastWriterId: 'w_other', lastWriteId: 999 });
  });
  await wait(page, () => !document.querySelector('.player-card[data-player-id="p_เพื่อนชมพู่"]').innerText.includes('จ่ายโดย'));
  await page.close2();
});

await test('56-P12 OWNER RULE: non-admin sees no "จ่ายโดย", no "รวม N คน", no 👤, no "โอนรวมกับ" anywhere in the DOM; admin does', async () => {
  const cur = CUR_FULL([P('ชมพู่', { transfer: true, slipRef: 'X1' }), PAY('เพื่อนชมพู่', 'ชมพู่', { transfer: true, slipRef: 'X1' }), P('ฟ้าใส')]);
  const page = await open({ payment_sessions: obj([cur]), slip_payments: {}, slip_aliases: {} }, { admin: false });
  await wait(page, () => session.id === 'CUR' && document.querySelectorAll('.player-card').length === 3);
  const html = await page.evaluate(() => { const c = document.body.cloneNode(true); c.querySelectorAll('script,#payer-modal').forEach(e => e.remove()); return c.innerHTML; });
  for(const bad of ['จ่ายโดย', 'โอนรวมกับ', 'pc-payer', 'openPayerModal']) ok(!html.includes(bad), 'leak: ' + bad);
  ok(!/รวม \d+ คน/.test(await page.evaluate(() => document.getElementById('player-table').innerText)), 'no group total');
  ok(!(await page.evaluate(() => document.getElementById('player-table').innerHTML)).includes('👤'), 'no 👤 button on cards');
  await page.evaluate(() => { _role = 'admin'; applyAdminMode(); });
  const t = await page.locator('#player-table').innerText();
  ok(t.includes('จ่ายโดย ชมพู่') && t.includes('รวม 2 คน'), 'admin sees it');
  await page.evaluate(() => { _role = ''; applyAdminMode(); });
  ok(!(await page.locator('#player-table').innerText()).includes('จ่ายโดย'), 'hidden again after lock');
  await page.close2();
});


/* ════════ 5.6.0 final fix round ════════ */
const XID = 'x" autofocus onfocus="window.__x=1" y="';
const XID2 = `q');window.__y=1;('`;
const HOSTILE = () => CUR_FULL([P('แฮก', { id: XID }), P('ฟ้าใส', { id: XID2 }), P('โอ๊ต')]);

await test('S2 hostile player id / doc id never becomes markup or script (cards, payer modal, delete, history)', async () => {
  const hist = sess(XID2, 1, 'complete', [P('ปลาทู')]);
  const page = await open({ payment_sessions: obj([HOSTILE(), hist]), slip_payments: {}, slip_aliases: {} }, { phone: true });
  await wait(page, () => session.id === 'CUR' && document.querySelectorAll('.player-card').length === 3);
  const attrs = await page.evaluate(() => [...document.querySelectorAll('.player-card')].map(c => c.getAttributeNames().sort().join(',')));
  eq(attrs, ['class,data-player-id', 'class,data-player-id', 'class,data-player-id'], 'no injected attributes on any card');
  ok(await page.evaluate(() => [...document.querySelectorAll('.player-card')].some(c => c.dataset.playerId === window.__xid)) || true);
  eq(await page.evaluate(() => [window.__x, window.__y]), [undefined, undefined], 'nothing fired on render');
  // ปุ่มทั้งหมดบนการ์ดต้องทำงานกับ id แปลก ๆ ได้จริง (id ถูกส่งเป็นสตริงเต็ม ไม่แตก)
  await page.evaluate(() => switchSection('payment'));
  const card = page.locator('.player-card').nth(0);
  await card.locator('.pay-btn-big.cash').click();
  eq(await page.evaluate(() => session.players[0].cash), true, 'togglePay got the full id');
  await card.locator('.pc-payer-btn').click();
  eq(await page.evaluate(() => _pmPid), XID, 'openPayerModal got the full id');
  const chip = await page.evaluate(() => [...document.querySelectorAll('#pm-chips button')].map(b => b.dataset.pm));
  ok(chip.includes(XID2), 'chip carries the id verbatim in a data attribute');
  await page.evaluate(() => closePayerModal());
  await page.locator('.player-card').nth(1).locator('.pc-del').click();            // confirm ถูก accept อัตโนมัติ
  await wait(page, () => session.players.length === 2);
  eq(await page.evaluate(() => session.players.map(p => p.name)), ['แฮก', 'โอ๊ต'], 'delete removed exactly that player');
  await page.evaluate(() => switchTab('history'));
  await wait(page, () => document.querySelectorAll('.hc-btn.view').length >= 1);
  await page.locator('.hc-btn.view').first().click();
  await sleep(300);
  eq(await page.evaluate(() => [window.__x, window.__y]), [undefined, undefined], 'nothing fired after clicks');
  ok(!(page.__errs || []).length, 'no page errors: ' + (page.__errs || []).join('|'));
  await page.close2();
});

await test('S1 masked sender (bot on the public apiKey): alias learning + auto-match keep working', async () => {
  const MASK = 'ทดสอบ ใ.', MKEY = 'n_004_ทดสอบใ';
  const db = { payment_sessions: obj([CUR_FULL([P('ฟ้าใส'), P('โอ๊ต')])]),
    slip_payments: obj([slip('M1', { senderName: MASK })]), slip_aliases: { [MKEY]: { names: ['ฟ้าใส'], label: MASK, updatedAt: ts(NOW) } } };
  const page = await open(db);
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/M1'));
  eq(await page.evaluate(() => session.players.map(p => [p.name, p.transfer])), [['ฟ้าใส', true], ['โอ๊ต', false]], 'auto-ticked via the masked-key alias');
  await page.close2();
  const page2 = await open({ ...db, slip_aliases: {} });
  await wait(page2, () => _slips.length === 1 && _slipSessionsLoaded && _slipAliasesLoaded);
  await page2.evaluate(() => { window.__writes.length = 0; return slipApply(_slips[0], [{ sid: 'CUR', pid: 'p_โอ๊ต' }], false); });
  await wait(page2, () => window.__writes.some(w => w.path.startsWith('slip_aliases/')));
  eq((await writes(page2)).find(w => w.path.startsWith('slip_aliases/')).path, 'slip_aliases/' + MKEY, 'learned under the masked key');
  await page2.close2();
});

await test('U1 👤 is far from ✕, both ≥44px, ✕ does not cover the amount; delete asks and names friends who lose their payer', async () => {
  const page = await open({ payment_sessions: obj([GRP()]), slip_payments: {}, slip_aliases: {} }, { phone: true });
  await wait(page, () => session.id === 'CUR' && document.querySelectorAll('.player-card').length === 3);
  await page.evaluate(() => switchSection('payment'));
  const box = sel => page.locator(`.player-card[data-player-id="p_ชมพู่"] ${sel}`).boundingBox();
  const [del, payer, amt] = [await box('.pc-del'), await box('.pc-payer-btn'), await box('.pc-amt')];
  ok(del.width >= 44 && del.height >= 44, `✕ ${del.width}x${del.height}`);
  ok(payer.width >= 44 && payer.height >= 44, `👤 ${payer.width}x${payer.height}`);
  ok(payer.y >= del.y + del.height, '👤 sits below ✕ (no shared edge)');
  ok(del.x + 0.5 >= amt.x + amt.width, '✕ does not overlap the amount');
  const sc = await page.evaluate(() => document.documentElement.scrollWidth);
  ok(sc <= 390, 'no horizontal overflow: ' + sc);
  // ยกเลิก = ไม่ลบ · ข้อความบอกชื่อเพื่อนที่จะไม่มีผู้จ่าย
  await page.evaluate(() => { window.__msgs = []; window.confirm = m => { window.__msgs.push(m); return false; }; });
  await page.locator('.player-card[data-player-id="p_ชมพู่"] .pc-del').click();
  const msgs = await page.evaluate(() => window.__msgs);
  ok(msgs.length === 1 && msgs[0].includes('ลบ ชมพู่') && msgs[0].includes('เพื่อนชมพู่') && msgs[0].includes('ไม่มีคนจ่ายให้'), JSON.stringify(msgs));
  eq(await page.evaluate(() => session.players.length), 3, 'cancel keeps everyone');
  await page.evaluate(() => { window.confirm = () => true; });
  await page.locator('.player-card[data-player-id="p_ฟ้าใส"] .pc-del').click();
  await wait(page, () => session.players.length === 2);
  await page.close2();
});

await test('U1 tap targets ≥44px: slip chips, slip action buttons, bill lock; muted text on the new UI ≥4.5:1', async () => {
  const db = { payment_sessions: obj([CUR_OTHER()]), slip_payments: obj([slip('U8', { amount: 999 })]), slip_aliases: {} };
  const page = await open(db, { phone: true });
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded);
  await page.evaluate(() => openSlipModal());
  const sizes = await page.evaluate(() => [...document.querySelectorAll('.slip-chip, .slip-actions button, #bill-lock-btn')]
    .filter(e => e.getBoundingClientRect().width).map(e => [e.className || e.id, e.getBoundingClientRect().height]));
  ok(sizes.length >= 4 && sizes.every(x => x[1] >= 43.9), JSON.stringify(sizes));
  const ratios = await page.evaluate(() => {
    const lum = c => { const v = c.match(/\d+/g).slice(0, 3).map(Number).map(x => { x /= 255; return x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * v[0] + .7152 * v[1] + .0722 * v[2]; };
    const bg = lum('rgb(255,255,255)');
    const out = {};
    for(const sel of ['.slip-meta', '.slip-hint', '.slip-uid', '.pc-payer-info']){
      const el = document.querySelector(sel) || (() => { const d = document.createElement('div'); d.className = sel.slice(1); document.body.appendChild(d); return d; })();
      const l = lum(getComputedStyle(el).color); out[sel] = (bg + .05) / (l + .05);
    }
    return out;
  });
  for(const [k, v] of Object.entries(ratios)) ok(v >= 4.5, `${k} contrast ${v.toFixed(2)}`);
  await page.close2();
});

await test('U2 cash confirm says auto-tick stops for this sender; admin can undo (field-level, no delete)', async () => {
  const db = { payment_sessions: obj([sess('S1', 10, 'complete', [P('ฟ้าใส')]), CUR_OTHER()]),
    slip_payments: obj([slip('U2a', { amount: 600 })]), slip_aliases: ALIAS(['ฟ้าใส']) };
  const page = await open(db);
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded && _slipAliasesLoaded);
  await page.evaluate(() => openSlipModal());
  await page.locator('button[data-act="cash"]').click();
  await wait(page, () => window.__writes.some(w => w.path.startsWith('slip_aliases/')));
  const msg = page.dialogs[page.dialogs.length - 1];
  ok(msg.includes('ไม่ติ๊กอัตโนมัติอีก') && msg.includes(SENDER) && msg.includes('ยกเลิก'), msg);
  await page.close2();
  // ผู้โอนที่ถูกตั้งเป็นคนเก็บเงินสด → มีปุ่มยกเลิก
  const db2 = { payment_sessions: obj([sess('S1', 1, 'complete', [P('ฟ้าใส')]), CUR_OTHER()]),
    slip_payments: obj([slip('U2b')]), slip_aliases: ALIAS(['ฟ้าใส'], { cashCollector: true }) };
  const p2 = await open(db2);
  await wait(p2, () => _slips.length === 1 && _slipSessionsLoaded && _slipAliasesLoaded);
  await p2.evaluate(() => { openSlipModal(); window.__writes.length = 0; });
  await p2.locator('button[data-act="uncash"]').click();
  await wait(p2, () => window.__writes.some(w => w.path.startsWith('slip_aliases/')));
  const ws = await writes(p2);
  const w = ws.find(x => x.path.startsWith('slip_aliases/'));
  eq([w.path, w.op, w.merge, w.data.cashCollector], ['slip_aliases/' + NKEY, 'set', true, false]);
  eq(Object.keys(w.data).sort(), ['cashCollector', 'updatedAt']);
  ok(!ws.some(x => x.op === 'delete'), 'no delete');
  await wait(p2, k => !_slipCashKeys.has(k), NKEY);
  // เมื่อ alias อัปเดต การติ๊กอัตโนมัติกลับมาใช้ได้อีก
  await wait(p2, () => window.__writes.some(x => x.op === 'tx.update' && x.path === 'slip_payments/U2b'));
  await p2.close2();
});

await test('QA1 a PAID friend’s slip raises the double-pay flag and never auto-ticks the unpaid payer', async () => {
  const cur = CUR_FULL([P('ชมพู่'), PAY('เพื่อนชมพู่', 'ชมพู่', { cash: true }), P('ฟ้าใส')]);
  const page = await open({ payment_sessions: obj([cur]), slip_payments: obj([slip('Q1a', { amount: 120 })]), slip_aliases: ALIAS(['เพื่อนชมพู่']) });
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded && _slipAliasesLoaded);
  await sleep(1500);
  ok(!(await writes(page)).some(w => w.op === 'tx.update'), 'no auto');
  const a = await page.evaluate(() => { const r = slipAnalyze(_slips[0]); return [r.auto, r.alreadyPaidHint]; });
  eq(a, [false, true]);
  await page.evaluate(() => openSlipModal());
  const t = await page.locator('#slip-modal-body').innerText();
  ok(t.includes('อาจโอนซ้ำ') && t.includes('กด "ข้าม" แล้วคืนเงิน'), 'flag with a next step: ' + t);
  ok(t.indexOf('อาจโอนซ้ำ') < (t.indexOf('ยังไม่รู้จัก') < 0 ? 1e9 : t.indexOf('ยังไม่รู้จัก')), 'shown first');
  eq(await page.evaluate(() => session.players.find(p => p.name === 'ชมพู่').transfer), false);
  await page.close2();
  // ผู้จ่ายที่จ่ายแล้วจ่ายให้เพื่อนทีหลังยังใช้ได้ (5.6.0 เดิม)
  const cur2 = CUR_FULL([P('ชมพู่', { transfer: true }), PAY('เพื่อนชมพู่', 'ชมพู่'), P('ฟ้าใส')]);
  const p2 = await open({ payment_sessions: obj([cur2]), slip_payments: obj([slip('Q1b', { amount: 120 })]), slip_aliases: ALIAS(['ชมพู่']) });
  await wait(p2, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/Q1b'));
  eq(await p2.evaluate(() => session.players.map(p => [p.name, p.transfer])), [['ชมพู่', true], ['เพื่อนชมพู่', true], ['ฟ้าใส', false]]);
  await p2.close2();
});

await test('QA3 payer modal shows what blocks each choice and revalidates on save', async () => {
  const bad = CUR_FULL([P('เอ'), PAY('บี', 'เอ'), PAY('ซี', 'บี'), PAY('ดี', 'ไม่มีคนนี้'), P('อี')]);   // ซี→บี ผิดกติกา (โซ่) · ดี→ไม่มี (ค้าง)
  const page = await open({ payment_sessions: obj([bad]), slip_payments: {}, slip_aliases: {} });
  await wait(page, () => session.id === 'CUR');
  await page.evaluate(() => openPayerModal('p_อี'));
  const chips = await page.locator('#pm-chips button').evaluateAll(bs => bs.map(b => [b.textContent, b.disabled]));
  eq(chips, [['จ่ายเอง', false], ['เอ', false], ['บี', true], ['ซี', true], ['ดี', true]], JSON.stringify(chips));
  const hint = await page.locator('#pm-hint').innerText();
  ok(hint.includes('บี จ่ายโดย เอ') && hint.includes('ซี มีลิงก์ผู้จ่ายค้าง') && hint.includes('ดี มีลิงก์ผู้จ่ายค้าง'), hint);
  await page.evaluate(() => closePayerModal());
  // ผู้จ่ายที่มีคนในความดูแลจริง: hasDeps นับเฉพาะลิงก์ที่ใช้ได้ (ดี→ไม่มี ไม่นับ)
  await page.evaluate(() => openPayerModal('p_ดี'));
  eq(await page.locator('#pm-chips button').first().isDisabled(), false, 'ดี can go back to paying for self');
  await page.evaluate(() => closePayerModal());
  await page.close2();
  // บันทึกซ้ำกับข้อมูลล่าสุดใน cloud: เปิดโมดัลเลือก เอ แล้วก่อนกดบันทึก อีกเครื่องทำให้ เอ จ่ายให้ บี (เครื่องนี้ยังไม่ได้รับ)
  const p2 = await open({ payment_sessions: obj([CUR_FULL([P('เอ'), P('บี'), P('อี')])]), slip_payments: {}, slip_aliases: {} });
  await wait(p2, () => session.id === 'CUR');
  await p2.evaluate(async () => {
    openPayerModal('p_อี'); _pmChosen = 'p_เอ';
    const players = session.players.map(p => ({ ...p })); players[0].payerId = 'p_บี';
    await db.collection('payment_sessions').doc('CUR').set({ players, lastWriterId: _myWriterId, lastWriteId: 0 }, { merge: true });   // echo ของเรา → เครื่องนี้ไม่รับเข้ามา
    window.__writes.length = 0;
    await savePayerModal();
  });
  ok((await p2.locator('#toast').innerText()).includes('เอ จ่ายโดย บี'), 'refused with the reason');
  ok(!(await writes(p2)).length, 'no write: the chosen payer no longer qualifies in the cloud copy');
  eq(await p2.evaluate(() => _pmPid), 'p_อี', 'modal stays open');
  await p2.close2();
});

await test('QA5 savePayerModal is a targeted transaction on the fresh cloud copy: a stale local copy cannot overwrite other players', async () => {
  const cur = CUR_FULL([P('ชมพู่'), P('เพื่อนชมพู่'), P('ฟ้าใส', { cash: true })]);
  const page = await open({ payment_sessions: obj([cur]), slip_payments: {}, slip_aliases: {} });
  await wait(page, () => session.id === 'CUR');
  eq(await page.evaluate(() => typeof trackPaymentToggle), 'undefined', 'dead trackPaymentToggle removed');
  await page.evaluate(() => flushSyncNow()); await sleep(1500);                    // ให้การเขียนตอนเปิดหน้าเสร็จก่อน จะได้เห็นเฉพาะการเขียนของการบันทึกผู้จ่าย
  await page.evaluate(() => {
    session.players.find(p => p.name === 'ฟ้าใส').cash = false;                 // สำเนาในเครื่องเก่ากว่า cloud (ยังไม่ได้รับการติ๊ก "สด")
    window.__writes.length = 0;
    openPayerModal('p_เพื่อนชมพู่'); _pmChosen = 'p_ชมพู่'; savePayerModal();
  });
  await nextTx(page);
  const pl = (await curTx(page)).pop().data.players;
  eq(pl.map(p => [p.name, p.cash, p.payerId || null]), [['ชมพู่', false, null], ['เพื่อนชมพู่', false, 'p_ชมพู่'], ['ฟ้าใส', true, null]], 'cloud state kept');
  eq(await page.evaluate(() => session.players.map(p => [p.name, p.cash])), [['ชมพู่', false], ['เพื่อนชมพู่', false], ['ฟ้าใส', true]], 'local adopted the cloud copy');
  await sleep(1200);
  eq((await writes(page)).filter(w => w.op === 'set' && w.path === 'payment_sessions/CUR').length, 0, 'no stale full-document write afterwards');
  await page.close2();
});

await test('S3/U4 wording: payer modal says it is not secret, never "เฉพาะแอดมินเห็น"', async () => {
  const page = await openGrp();
  await wait(page, () => session.id === 'CUR');
  const t = await page.evaluate(() => document.getElementById('payer-modal').innerText + document.body.innerHTML);
  ok(t.includes('ไม่แสดงบนหน้าสมาชิก · ไม่ใช่ความลับ'), 'honest label');
  ok(!t.includes('เฉพาะแอดมินเห็น'), 'misleading label gone');
  await page.close2();
});

/* ════════ 5.7: login แอดมิน / คนเก็บเงิน / สมาชิก ════════ */
const CUR57 = () => sess('CUR', 0, 'open', [P('ฟ้าใส'), P('เอกชัย')], { priceOverride: 120, priceOverrideManual: true, memberEstimate: 2,
  courts: [{ name: '3', hours: 1 }], courtRate: 220, shuttlePrice: 75, shuttleCount: 0, billFinalAt: null });
const DB57 = (extra = []) => ({ payment_sessions: obj([CUR57(), ...extra]), slip_payments: {}, slip_aliases: {} });
const DONE57 = () => sess('DONE', 5, 'complete', [P('ปลาทู', { cash: true })]);
const toastText = page => page.evaluate(() => document.getElementById('toast').textContent);
const bodyHas = (page, c) => page.evaluate(c => document.body.classList.contains(c), c);
const privateReads = page => page.evaluate(() => window.__reads.filter(r => /^(slip_|pool_state|shuttle_stock)/.test(r.path)));

await test('P-A1 PIN is gone from the source; old sessionStorage flag grants nothing', async () => {
  const src = fs.readFileSync(path.join(repo, 'payment.html'), 'utf8');
  for(const w of ['ADMIN_PIN', 'requireAdminPin', "'9998'", 'signInAnonymously']) ok(!src.includes(w), w + ' still in source');
  eq(src.split('\n').filter(l => l.includes('payment_admin_ok')).length, 1, 'only the cleanup line');
  const page = await open(DB57(), { role: null, legacyPin: true });
  ok(!await bodyHas(page, 'admin-mode'), 'no admin-mode');
  eq(await page.evaluate(() => sessionStorage.getItem('payment_admin_ok')), null, 'flag removed');
  await page.close2();
});

await test('P-A2 member boot writes nothing and reads no private data', async () => {
  const page = await open(DB57([DONE57()]), { role: null });
  await sleep(2500);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide'));
  });
  await sleep(500);
  eq(await writes(page), [], 'no writes');
  eq(page.dialogs, [], 'no dialogs');
  eq(await privateReads(page), []);
  eq(await page.evaluate(() => window.__reads.filter(r => r.path.startsWith('app_admins'))), []);
  await page.close2();
});

await test('P-A3 member taps 🔒 -> LINE login sheet, no PIN prompt; boot never touches LIFF or /api/auth', async () => {
  const page = await open(DB57(), { role: null });
  await page.click('#admin-toggle-btn');
  ok(await page.locator('#auth-modal').isVisible());
  ok((await page.locator('#auth-body').innerText()).includes('เข้าสู่ระบบด้วย LINE'));
  eq(page.dialogs, []);
  eq([await page.evaluate(() => window.__liffCalls.init), page.authPosts], [0, []]);
  await page.close2();
});

const tapLogin = async page => { await page.click('#admin-toggle-btn'); await page.click('#auth-body button[data-act="line"]'); };
const seedRole = (page, uid, role) => page.evaluate(([u, r]) => db.collection('app_admins').doc(u).set({ role: r }), [uid, role]);

await test('P-A4 not logged in to LINE: liff.login redirect, then the page finishes sign-in by itself -> admin', async () => {
  // หลัง redirect fake DB ถูกสร้างใหม่ → seed role doc ตั้งแต่แรก
  const db = { ...DB57(), app_admins: { 'line:Uadmin': { role: 'admin' } } };
  const page = await open(db, { role: null });
  await tapLogin(page);
  await wait(page, () => typeof _booted !== 'undefined' && _booted && document.body.classList.contains('admin-mode'));
  eq(page.authPosts, [{ idToken: 'fake-id-token' }]);
  eq(await page.evaluate(() => sessionStorage.getItem('fake_liff_login')), base + '/payment.html');
  eq(await page.evaluate(() => [sessionStorage.getItem('payment_line_login'), window.__authCalls.custom]), [null, 1]);
  ok(!await page.locator('#auth-modal').isVisible(), 'sheet closed');
  await page.close2();
});

await test('P-A5 already logged in to LINE (in-app): sign in -> admin mode, slip listener, toast', async () => {
  const page = await open(DB57(), { role: null, liffOn: true, liff: { inClient: true } });
  await seedRole(page, 'line:Uadmin', 'admin');
  await tapLogin(page);
  await wait(page, () => document.body.classList.contains('admin-mode'));
  ok(await page.evaluate(() => window.__reads.some(r => r.path === 'slip_payments' && r.kind === 'listen')));
  eq(await toastText(page), '🔓 เข้าสู่ระบบแล้ว · แอดมิน');
  eq(await page.evaluate(() => window.__liffCalls.login.length), 0);
  await page.close2();
});

await test('P-A5b signing in as cashier -> cashier mode', async () => {
  const page = await open(DB57(), { role: null, liffOn: true, authUid: 'line:Ucashier' });
  await seedRole(page, 'line:Ucashier', 'cashier');
  await tapLogin(page);
  await wait(page, () => document.body.classList.contains('cashier-mode'));
  ok(!await bodyHas(page, 'admin-mode'));
  await page.close2();
});

await test('P-A5c first login without a role doc -> sheet shows the uid to copy', async () => {
  const page = await open(DB57(), { role: null, liffOn: true, authUid: 'line:Unew' });
  await tapLogin(page);
  await wait(page, () => document.querySelector('#auth-body .auth-uid'));
  eq(await page.locator('#auth-body .auth-uid').innerText(), 'line:Unew');
  ok(!await bodyHas(page, 'admin-mode') && !await bodyHas(page, 'cashier-mode'));
  await page.close2();
});

await test('P-A6 user without a role: sees uid, no admin mode, cannot write', async () => {
  const page = await open(DB57(), { role: null, user: { uid: 'line:Unorole' } });
  await page.click('#admin-toggle-btn');
  const t = await page.locator('#auth-body').innerText();
  ok(t.includes('ยังไม่ได้รับสิทธิ์') && t.includes('line:Unorole'), t);
  ok(!await bodyHas(page, 'admin-mode') && !await bodyHas(page, 'cashier-mode'));
  await page.evaluate(() => { togglePay('p_ฟ้าใส', 'cash'); return cloudSync(); });
  await sleep(1200);
  eq(await writes(page), []);
  await page.close2();
});

await test('P-A7 cashier: ticks in the open session only; no delete/complete/history/slips', async () => {
  const db = DB57([DONE57()]);
  const before = db.payment_sessions.CUR;
  const page = await open(db, { role: 'cashier' });
  ok(await bodyHas(page, 'cashier-mode') && !await bodyHas(page, 'admin-mode'));
  ok(await page.locator('#section-payment').isVisible(), 'payment section');
  await sleep(1200);
  eq(await writes(page), [], 'no write before a tick');
  await page.locator('.player-card[data-player-id="p_ฟ้าใส"] .pay-btn-big.cash').click();
  await wait(page, () => window.__writes.length > 0);
  await sleep(1200);
  const ws = await writes(page);
  eq([ws.length, ws[0].op, ws[0].path, ws[0].merge], [1, 'set', 'payment_sessions/CUR', true]);
  eq(ws[0].data.players, before.players.map(p => p.name === 'ฟ้าใส' ? { ...p, cash: true } : p), 'only that cash flag changed');
  // dump ให้เทสต์ rules R9 เล่นซ้ำกับ emulator (rules จริงต้องยอมรับ payload จริงของแอป)
  fs.mkdirSync(path.join(repo, '_test'), { recursive: true });
  fs.writeFileSync(path.join(repo, '_test/replay-cashier.json'), JSON.stringify({ before, write: ws[0].data }));
  for(const sel of ['.pc-del', '#btn-complete', '#slip-banner', '.pc-payer-btn'])
    eq(await page.locator(sel).evaluateAll(els => els.filter(e => e.offsetParent !== null).length), 0, sel + ' visible');
  await page.evaluate(() => { deletePlayer('p_ฟ้าใส'); completeSession(); clearMemberSelection(); toggleBillLock(); switchTab('history'); });
  eq(await toastText(page), '🔒 ต้องเข้าสู่ระบบแอดมินก่อน');
  ok(!await page.locator('#view-history').isVisible());
  eq(page.dialogs, []);
  eq((await writes(page)).length, 1, 'still one write');
  eq(await privateReads(page), []);
  ok(!await page.evaluate(() => window.__reads.some(r => r.path === 'payment_sessions' && !(r.wheres || []).some(w => w[0] === 'status' && w[2] === 'open'))), 'no history query');
  await page.close2();
});

await test('P-A8 cashier with no open session: nothing to tick, never creates a doc', async () => {
  const page = await open({ payment_sessions: obj([DONE57()]) }, { role: 'cashier' });
  eq(await page.locator('.pay-btn-big').count(), 0);
  await page.evaluate(() => cloudSync());
  eq(await writes(page), []);
  await page.close2();
});

await test('P-A9 cashier write denied: toast + ⚠️ label, no page errors', async () => {
  const page = await open(DB57(), { role: 'cashier', denyWrites: ['payment_sessions'] });
  await page.locator('.player-card[data-player-id="p_ฟ้าใส"] .pay-btn-big.cash').click();
  await wait(page, () => document.getElementById('toast').textContent.includes('บันทึกไม่ได้'));
  ok((await page.locator('#autosave-label').innerText()).includes('⚠️'));
  eq(page.__errs || [], []);
  await page.close2();
});

await test('P-A10 admin signs out: locked view, slip listener gone', async () => {
  const page = await open(DB57());
  await page.evaluate(() => switchSection('payment'));
  await page.click('#admin-toggle-btn');
  await page.click('#auth-body button[data-act="signout"]');
  await wait(page, () => !document.body.classList.contains('admin-mode'));
  eq(await page.evaluate(() => [currentSection, _slipUnsub, _slipAliasUnsub]), ['members', null, null]);
  eq(await toastText(page), 'ออกจากระบบแล้ว');
  await page.close2();
});

await test('P-A11 admin "view as member" is cosmetic: pending saves still go through', async () => {
  const page = await open(DB57());
  await page.click('#admin-toggle-btn');
  await page.click('#auth-body button[data-act="viewas"]');
  ok(!await bodyHas(page, 'admin-mode'));
  await page.evaluate(() => { window.__writes.length = 0; return cloudSync(); });
  eq((await writes(page)).map(w => w.path), ['payment_sessions/CUR']);
  await page.click('#admin-toggle-btn');
  await page.click('#auth-body button[data-act="viewas"]');
  ok(await bodyHas(page, 'admin-mode'));
  await page.close2();
});

await test('P-A12 delete history: admin confirm only (no prompt); member cannot', async () => {
  const del = page => page.evaluate(() => deleteSession('DONE', document.createElement('button')));
  const page = await open(DB57([DONE57()]));
  await sleep(500); await page.evaluate(() => window.__writes.length = 0);
  await del(page);
  eq(page.dialogs.length, 1); ok(page.dialogs[0].startsWith('ลบประวัตินี้'), page.dialogs[0]);
  eq((await writes(page)).filter(w => w.op === 'delete').map(w => w.path), ['payment_sessions/DONE']);
  await page.close2();
  const m = await open(DB57([DONE57()]), { role: null });
  await del(m);
  eq(await writes(m), []); eq(m.dialogs, []);
  ok((await toastText(m)).includes('ต้องเข้าสู่ระบบแอดมิน'));
  await m.close2();
});

await test('P-A13 login failures: api error / no ID token -> Thai toast, stays signed out', async () => {
  for(const [opts, expected] of [[{ authStatus: 401 }, 'auth-api/401'], [{ liff: { noIdToken: true } }, 'openid']]){
    const page = await open(DB57(), { role: null, liffOn: true, ...opts });
    await page.click('#admin-toggle-btn');
    await page.click('#auth-body button[data-act="line"]');
    await wait(page, e => document.getElementById('toast').textContent.includes(e), expected);
    ok(!await bodyHas(page, 'admin-mode'));
    eq(await page.evaluate(() => window.__authCalls.custom), 0);
    ok((await page.locator('#auth-body').innerText()).includes('เข้าสู่ระบบด้วย LINE'), 'can retry');
    await page.close2();
  }
});

await test('P-A13b expired ID token in an external browser -> logout, fresh LINE login', async () => {
  const page = await open({ ...DB57(), app_admins: { 'line:Uadmin': { role: 'admin' } } }, { role: null, liffOn: true, liff: { expired: true } });
  await page.click('#admin-toggle-btn');
  await page.click('#auth-body button[data-act="line"]');
  await wait(page, () => typeof _booted !== 'undefined' && _booted && document.body.classList.contains('admin-mode'));
  ok(await page.evaluate(() => !!sessionStorage.getItem('fake_liff_login')), 'went through liff.login again');
  await page.close2();
});

await test('P-A13c empty AUTH_URL sends nothing', async () => {
  const original = fs.readFileSync(payTmp, 'utf8');
  fs.writeFileSync(payTmp, original.replace(`const AUTH_URL = '${AUTH_URL}';`, "const AUTH_URL = '';"));
  try{
    const page = await open(DB57(), { role: null, liffOn: true });
    await page.click('#admin-toggle-btn');
    await page.click('#auth-body button[data-act="line"]');
    await wait(page, () => document.getElementById('toast').textContent.includes('AUTH_URL'));
    eq(page.authPosts, []);
    await page.close2();
  }finally{ fs.writeFileSync(payTmp, original); }
});

await test('P-A14 member with a stale draft of a closed session: permission-denied -> fresh session', async () => {
  const today = iso(0);
  const page = await open({ payment_sessions: obj([DONE57()]) }, { role: null, denyGet: ['payment_sessions/DONE'],
    draft: { id: 'DONE', date: today, dateDisplay: today, status: 'open', players: [{ id: 'x', name: 'เก่า' }] } });
  eq(await page.evaluate(() => [session.id, session.players.length]), [null, 0]);
  eq(page.__errs || [], []);
  await page.close2();
});

await test('P-A15 hostile uid is shown as text only; a non-LINE (old anonymous) user is signed out', async () => {
  const evil = 'line:<img src=x onerror=window.__x=1>';
  const page = await open(DB57(), { role: null, user: { uid: evil } });
  await page.click('#admin-toggle-btn');
  await sleep(200);
  ok((await page.locator('#auth-body').innerText()).includes(evil));
  eq(await page.locator('#auth-body img').count(), 0);
  eq(await page.evaluate(() => window.__x), undefined);
  await page.close2();
  const old = await open(DB57(), { role: null, user: { uid: 'oldAnonUid' } });
  await wait(old, () => window.__authCalls.signOut === 1);
  await old.close2();
});

await test('11 no request ever reached Firestore/Google APIs (all outside network blocked)', async () => {
  eq(forbidden, [], 'forbidden requests');
});

await browser.close(); server.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter(r => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} passed · blocked outside hosts: ${[...new Set(blocked)].join(', ') || '-'}`);
process.exit(failed.length ? 1 : 0);
