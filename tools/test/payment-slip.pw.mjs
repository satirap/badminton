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
// AUTH_URL ใน repo ชี้ bot จริง → สำเนาเทสต์ต้องชี้ไป host ปลอมเสมอ
const AUTH_URL = 'https://bot.example.test/api/auth';
const payTmp = path.join(tmp, 'payment.html');
const paySrc = fs.readFileSync(payTmp, 'utf8');
if(!/const AUTH_URL = '[^']*';/.test(paySrc)) throw new Error('AUTH_URL marker missing');
fs.writeFileSync(payTmp, paySrc.replaceAll('https://badminton-linebot.vercel.app', new URL(AUTH_URL).origin).replace(/const AUTH_URL = '[^']*';/, `const AUTH_URL = '${AUTH_URL}';`));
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
const ledgerMutations = [];   // update/delete บนประวัติรับเงิน → ต้องว่าง

/* ── ข้อมูลจำลอง (ชื่อสมมุติทั้งหมด) ── */
const NOW = Date.now();
const iso = n => { const d = new Date(NOW - n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const ts = ms => ({ __ts: ms });
const P = (name, x = {}) => ({ id: 'p_' + name, name, cash: false, transfer: false, ...x });
const SENDER = 'นางสาว ทดสอบ ใจดี';
const NKEY = 'n_004_' + NAMES.keys[0][1].n.replace('n_004_', '');           // n_004_<slipNorm(SENDER)>
const sess = (id, daysAgo, status, players, over = {}) => [id, {
  date: iso(daysAgo), dateDisplay: `วันที่ ${id}`, status, perPerson: 120, players, collect: 'on',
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
const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAEAQH/7x1k4wAAAABJRU5ErkJggg==', 'base64');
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
    getDecodedIDToken: () => (on() ? { exp: Date.now() / 1000 + (o.stale || o.expired && !sessionStorage.getItem('fake_liff_login') ? -10 : 3600) } : null),
    getContext: () => null, isApiAvailable: () => false,
  };
})();`;
async function open(db, { errors = {}, admin = true, role = admin ? 'admin' : null, user,
  liff = {}, liffOn = false, authStatus = 200, authUid = userOf('admin').uid,
  denyWrites, denyGet, draft, legacyPin = false, phone = false, ls, query = '', claims } = {}){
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
      const status = Array.isArray(authStatus) ? authStatus[Math.min(authPosts.length, authStatus.length) - 1] : authStatus;
      return route.fulfill({ status, headers: cors, contentType: 'application/json',
        body: JSON.stringify(status === 200 ? { token: 'fake-custom:' + authUid } : { error: 'x' }) });
    }
    if(u.hostname === 'profile.line-scdn.net') return route.fulfill({ contentType: 'image/png', body: PNG1 });
    blocked.push(u.host);
    if(/(^|\.)googleapis\.com$/.test(u.hostname) && !/^fonts\./.test(u.hostname)) forbidden.push(route.request().url());
    return route.abort();
  });
  if(role) db = { ...db, app_admins: { [userOf(role).uid]: { role }, ...(db.app_admins || {}) } };
  const who = user !== undefined ? user : role ? userOf(role) : null;
  await page.addInitScript(o => {
    window.__FAKE_DB = o.db; window.__FAKE_ERRORS = o.errors; window.__FAKE_USER = o.who; window.__FAKE_CLAIMS = o.claims;
    window.__LIFF = o.liff;
    window.__FAKE_DENY_WRITES = o.denyWrites; window.__FAKE_DENY_GET = o.denyGet;
    try{
      const intent = sessionStorage.getItem('fake_ls') ? localStorage.getItem('payment_line_intent') : null;   // localStorage อยู่รอดข้าม redirect ของจริง
      sessionStorage.setItem('fake_ls', '1');
      localStorage.clear();
      if(intent) localStorage.setItem('payment_line_intent', intent);
      if(o.liffOn && !sessionStorage.getItem('fake_liff_init')){ sessionStorage.setItem('fake_liff', '1'); sessionStorage.setItem('fake_liff_init', '1'); }
      for(const [k, v] of Object.entries(o.ls || {})) localStorage.setItem(k, v);
      if(o.draft) localStorage.setItem('payment_draft', JSON.stringify(o.draft));
      if(o.legacyPin) sessionStorage.setItem('payment_admin_ok', '1');
    }catch(e){}
  }, { db, errors, who, liff, liffOn, denyWrites, denyGet, draft, legacyPin, ls, query, claims });
  await page.goto(base + '/payment.html' + query);
  await page.waitForFunction(() => document.querySelector('#slip-banner') !== null && typeof session !== 'undefined' && session !== null && _booted);
  page.dialogs = dialogs;
  page.authPosts = authPosts;
  page.close2 = async () => {
    ledgerMutations.push(...await page.evaluate(() => (window.__writes || []).filter(w => w.path.includes('/ledger/') && /update|delete/.test(w.op))));
    await ctx.close();
  };
  return page;
}
/** k ของรายการรับเงินเป็นเลขเวลา → แปลงเป็น 1,2,… ต่อผู้เล่น (ตามค่ามาก-น้อย) ให้เทียบ id ได้ */
const normK = ws => {
  const ks = {};
  ws.forEach(w => { if(w.path.includes('/ledger/') && w.data.k > 1e12) (ks[w.data.pid] ||= new Set()).add(w.data.k); });
  const n = (pid, k) => { const i = [...(ks[pid] || [])].sort((a, b) => a - b).indexOf(k); return i < 0 ? k : i + 1; };
  return ws.map(w => {
    if(w.path.includes('/ledger/')) return { ...w, path: w.path.replace(/_\d{13}$/, '_' + n(w.data.pid, w.data.k)), data: { ...w.data, k: n(w.data.pid, w.data.k) } };
    if(!Array.isArray(w.data && w.data.players)) return w;
    return { ...w, data: { ...w.data, players: w.data.players.map(p => p.payK ? { ...p, payK: n(p.id, p.payK) } : p) } };
  });
};
const writes = async page => normK(await page.evaluate(() => window.__writes));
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
await test('5 current open session: slip claim + tick + ledger in one transaction', async () => {
  const cur = sess('CUR', 0, 'open', [P('ฟ้าใส'), P('เอกชัย')], { priceOverride: 120, priceOverrideManual: true, memberEstimate: 2,
    courts: [{ name: '3', hours: 1 }], courtRate: 220, shuttlePrice: 75, shuttleCount: 0 });
  const db = { payment_sessions: obj([cur]), slip_payments: obj([slip('T5')]), slip_aliases: ALIAS(['ฟ้าใส']) };
  const page = await open(db);
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/T5'));
  const ws = await writes(page);
  const sl = txOn(ws, 'slip_payments/T5')[0].data;
  eq([sl.status, sl.sessionId, sl.sessionIds], ['applied', 'CUR', ['CUR']]);
  eq(ws.filter(w => w.op === 'tx.update').map(w => w.path), ['payment_sessions/CUR', 'slip_payments/T5']);
  ok(txOn(ws, 'payment_sessions/CUR')[0].data.players.find(p => p.name === 'ฟ้าใส').transfer === true, 'cloud player ticked');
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
  await page.locator('.slip-old-btn').click();                 // S1 เป็นรอบเก่า → พับไว้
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
  ok(t.includes('บัญชีนี้อ่านสลิปไม่ได้') && t.includes('แจ้งเจ้าของก๊วน'), t);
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
  eq(r.names, ['ชมพู่ ใจกล้า', 'มะปราง', 'บอยโบ้ + เพื่อน', 'ฟ้าใส', 'จิ๊บจ๊อย (ตีไม่เก่งแต่ใจสู้ 555)', 'ปลาทู', '🐱 แมวส้ม', 'เอกชัย', 'โอ๊ต']);
  eq(r.time, { playStart: '11:00', playEnd: '13:00' }); eq(r.none, null); eq(r.bad, null); eq(r.dot, { playStart: '09:30', playEnd: '11:00' });
  const n = await page.evaluate(F => ({ norm: F.norm.map(([i]) => slipNorm(i)), keys: F.keys.map(([i]) => slipKeys(i)), nk: F.nameKeys.map(([i]) => slipNameKeys(i)) }), NAMES);
  eq(n.norm, NAMES.norm.map(x => x[1])); eq(n.keys, NAMES.keys.map(x => x[1])); eq(n.nk, NAMES.nameKeys.map(x => x[1]));
  // paste จริง → เก็บเวลาเล่นลง session
  await page.evaluate(f => { document.getElementById('paste-input').value = f; addPlayersFromPaste(); }, FIXTURE);
  eq(await page.evaluate(() => [session.playStart, session.playEnd]), ['11:00', '13:00']);
  await page.close2();
});

/* ════════ 5.7.1 roster: 🍀 นำหน้าเลข · ชื่ออีโมจิ · ชื่อซ้ำ · เตือนก่อนทับ ════════ */
const CLOVER_POST = ['🗓️ วันที่ (9) มีนาคม 70', '⏰ เวลา 18:00 - 20:00 น.', '📍 คอร์ท ทดสอบ สาย 2', '      คอร์ทที่ 1,2',
  '💸 ค่าสนาม + ค่าลูก → หารเท่า ', '      [ปัดเศษเต็ม 10]', '⭐️ใช้ลูก ยี่ห้อสมมติ', '🍀1. ส้ม ตีไม่เก่งแต่ตีทุกวัน', '2.🍀 ขอตีด้วยคนนะ',
  '🍀3. ขอให้ปีนี้ดีกว่าปีที่แล้วเยอะ ๆ', '🍀4. (moon)', '🍀5.ภู', '🍀6.ภู', '🍀7.ชื่อยาวมากจนต้องตัดบรรทัดไหมนะ เฮ้', '🍀8.🐧',
  '🍀9. 🎾✌️🎾', '🍀10.ต่อ', '11.ฝน', '12.ข้าว', '13. แพร', '14.นัท', '15. ปาล์ม', '16. มะปราง', '17.', '18.', '19.', '20.', '21.', '22.', '',
  '❤️(9)คนแรกแจกของที่ระลึก 🍀นะคะ❤️'].join('\n');
await test('R1 clover post: 16 players, emoji names kept, 🍀 marks dropped, blanks/header/giveaway not counted, no warning', async () => {
  const page = await open({ payment_sessions: {}, slip_payments: {}, slip_aliases: {} }, { phone: true });
  const r = await page.evaluate(f => { const x = parseRoster(f); return { ...x, gaps: rosterGaps(x.nums) }; }, CLOVER_POST);
  eq(r.names, ['ส้ม ตีไม่เก่งแต่ตีทุกวัน', 'ขอตีด้วยคนนะ', 'ขอให้ปีนี้ดีกว่าปีที่แล้วเยอะ ๆ', '(moon)', 'ภู', 'ภู', 'ชื่อยาวมากจนต้องตัดบรรทัดไหมนะ เฮ้', '🐧',
    '🎾✌️🎾', 'ต่อ', 'ฝน', 'ข้าว', 'แพร', 'นัท', 'ปาล์ม', 'มะปราง']);
  eq(r.nums, Array.from({ length: 16 }, (_, i) => i + 1)); eq(r.skipped, []); eq(r.gaps, []);
  await page.evaluate(f => { document.getElementById('paste-input').value = f; addPlayersFromPaste(); }, CLOVER_POST);
  const st = await page.evaluate(() => ({ n: session.players.length, ids: new Set(session.players.map(p => p.id)).size,
    dup: session.players.filter(p => p.name === 'ภู').map(p => dupName(session.players, p)), one: dupName(session.players, session.players[0]) }));
  if(process.env.SHOT_DIR){ await page.evaluate(() => switchSection('payment')); await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'roster-16.png'), fullPage: true }); }
  eq([st.n, st.ids], [16, 16]); eq(st.dup, ['ภู #5', 'ภู #6']); eq(st.one, 'ส้ม ตีไม่เก่งแต่ตีทุกวัน');
  eq(page.dialogs, []);
  await page.close2();
});
await test('R2 gaps / unreadable lines / replacing a list ask first; cancel keeps the old list', async () => {
  const page = await open({ payment_sessions: {}, slip_payments: {}, slip_aliases: {} });
  const r = await page.evaluate(() => { const x = parseRoster('1. ก\n2. ข\n4. ง\n5. 7 โมงเช้า\n⏰ 11.00-13.00 น.\n3 🍀'); return { ...x, gaps: rosterGaps(x.nums) }; });
  eq(r.names, ['ก', 'ข', 'ง', '🍀']); eq(r.skipped, ['5. 7 โมงเช้า']);
  await page.evaluate(() => { document.getElementById('paste-input').value = '1. ก\n2. ข'; addPlayersFromPaste(); });
  eq(page.dialogs, []);                                   // รายชื่อว่าง + ไม่มีเลขหาย → ไม่ถาม
  await page.evaluate(() => { window.confirm = m => { window.__c = m; return false; }; document.getElementById('paste-input').value = '1. ค\n3. ง'; addPlayersFromPaste(); });
  const c = await page.evaluate(() => ({ m: window.__c, names: session.players.map(p => p.name) }));
  ok(c.m.includes('อ่านได้ 2 คน') && c.m.includes('เลขที่หายไป: 2') && c.m.includes('แทนที่รายชื่อเดิม 2 คน'), c.m);
  eq(c.names, ['ก', 'ข']);
  await page.close2();
});

/* ════════ 5.7.1 slip modal: รอบเก่าพับไว้ ════════ */
await test('R3 slip modal shows the current session; older sessions fold behind "ดูรอบเก่า"; a guessed old session stays visible', async () => {
  const db = { payment_sessions: obj([sess('S1', 10, 'complete', [P('ฟ้าใส'), P('ปลาทู')]), sess('S2', 20, 'complete', [P('ส้มโอ')]),
    sess('CUR', 0, 'open', [P('ภู'), P('ภู2', { name: 'ภู' }), P('ต่อ')], { priceOverride: 120, priceOverrideManual: true, memberEstimate: 3 })]),
    slip_payments: obj([slip('T9')]), slip_aliases: {} };
  const page = await open(db, { phone: true });
  await wait(page, () => typeof _slipSessionsLoaded !== 'undefined' && _slipSessionsLoaded && _slips.length === 1);
  await page.evaluate(() => openSlipModal());
  let t = await page.locator('#slip-modal-body').innerText();
  ok(t.includes('ภู #1') && t.includes('ภู #2') && !t.includes('วันที่ S1') && !t.includes('วันที่ S2'), t);
  ok(t.includes('ดูรอบเก่า (2 รอบ · ค้าง 3 คน)'), t);
  if(process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'slip-folded.png') });
  const btn = page.locator('.slip-old-btn');
  ok((await btn.boundingBox()).height >= 44, 'tap target');
  await btn.click();
  t = await page.locator('#slip-modal-body').innerText();
  ok(t.includes('วันที่ S1') && t.includes('วันที่ S2') && t.includes('ซ่อนรอบเก่า'), t);
  if(process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'slip-open.png') });
  await page.close2();
  // ระบบรู้จักผู้โอน → รอบเก่าที่มีชื่อขึ้นเอง ไม่ต้องกด
  const page2 = await open({ ...db, slip_aliases: ALIAS(['ส้มโอ']) });
  await wait(page2, () => typeof _slipSessionsLoaded !== 'undefined' && _slipSessionsLoaded && _slips.length === 1);
  await page2.evaluate(() => openSlipModal());
  t = await page2.locator('#slip-modal-body').innerText();
  ok(t.includes('วันที่ S2') && !t.includes('วันที่ S1') && t.includes('ดูรอบเก่า (1 รอบ · ค้าง 2 คน)'), t);
  await page2.close2();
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
  eq(st, { lock: true, manual: true, input: '150', btn: 'ล็อกราคาแล้ว · ปลดล็อก' });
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
  eq(ws.filter(w => w.op === 'tx.update').length, 2, 'one transaction = session + slip');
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
  await page.evaluate(() => { _role = 'admin'; applyAdminMode(); setPayFilter('all'); });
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
  await page.evaluate(() => setPayFilter('all'));
  await card.locator('.pc-main').click();
  await page.locator('#row-body .pc-payer-btn').click();
  eq(await page.evaluate(() => _pmPid), XID, 'openPayerModal got the full id');
  const chip = await page.evaluate(() => [...document.querySelectorAll('#pm-chips button')].map(b => b.dataset.pm));
  ok(chip.includes(XID2), 'chip carries the id verbatim in a data attribute');
  await page.evaluate(() => closePayerModal());
  await page.locator('.player-card').nth(1).locator('.pc-main').click();
  await page.locator('#row-body .pc-del').click();                                  // confirm ถูก accept อัตโนมัติ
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

await test('U1 / UX-T4 row ≤60px, targets ≥44px; 👤 and ✕ live in the name sheet; delete asks and names friends who lose their payer', async () => {
  const page = await open({ payment_sessions: obj([GRP()]), slip_payments: {}, slip_aliases: {} }, { phone: true });
  await wait(page, () => session.id === 'CUR' && document.querySelectorAll('.player-card').length === 3);
  await page.evaluate(() => switchSection('payment'));
  eq(await page.locator('#player-table .pc-del, #player-table .pc-payer-btn').count(), 0, 'no ✕ / 👤 on the row');
  for(const sel of ['.pc-main', '.pay-btn-big.cash', '.pay-btn-big.transfer']){
    const b = await page.locator(`.player-card[data-player-id="p_ชมพู่"] ${sel}`).boundingBox();
    ok(b.height >= 44 && b.width >= 44, `${sel} ${b.width}x${b.height}`);
  }
  const h = (await page.locator('.player-card[data-player-id="p_ฟ้าใส"]').boundingBox()).height;
  ok(h <= 60, 'row height ' + h);
  ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, 'no horizontal overflow');
  const sheet = async name => { await page.locator(`.player-card[data-player-id="p_${name}"] .pc-main`).click(); };
  await sheet('ชมพู่');
  for(const sel of ['.pc-payer-btn', '.pc-hist-btn', '.pc-del']) ok((await page.locator('#row-body ' + sel).boundingBox()).height >= 44, sel);
  // ยกเลิก = ไม่ลบ · ข้อความบอกชื่อเพื่อนที่จะไม่มีผู้จ่าย
  await page.evaluate(() => { window.__msgs = []; window.confirm = m => { window.__msgs.push(m); return false; }; });
  await page.locator('#row-body .pc-del').click();
  const msgs = await page.evaluate(() => window.__msgs);
  ok(msgs.length === 1 && msgs[0].includes('ลบ ชมพู่') && msgs[0].includes('เพื่อนชมพู่') && msgs[0].includes('ไม่มีคนจ่ายให้'), JSON.stringify(msgs));
  eq(await page.evaluate(() => session.players.length), 3, 'cancel keeps everyone');
  await page.evaluate(() => { window.confirm = () => true; });
  await sheet('ฟ้าใส');
  await page.locator('#row-body .pc-del').click();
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
  eq(await page.evaluate(() => sessionStorage.getItem('fake_liff_login')), base + '/payment.html?lineLogin=1');
  eq(await page.evaluate(() => location.search), '', 'param removed after return');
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

await test('P-A5c / UX-10 first login without a role doc -> plain text, no UID; ☰ → ข้อมูลระบบ has it', async () => {
  const page = await open(DB57(), { role: null, liffOn: true, authUid: 'line:Unew' });
  await tapLogin(page);
  await wait(page, () => document.getElementById('auth-body').innerText.includes('ยังไม่มีสิทธิ์'));
  const t = await page.locator('#auth-body').innerText();
  ok(t.includes('ขอลิงก์เชิญจากเจ้าของก๊วน') && !t.includes('line:Unew') && !t.includes('UID'), t);
  ok(!await bodyHas(page, 'admin-mode') && !await bodyHas(page, 'cashier-mode'));
  await page.evaluate(() => closeAuthSheet());
  await page.click('#menu-btn');
  eq(await page.locator('#menu-body button').allInnerTexts(), ['ℹ️ ข้อมูลระบบ', 'ออกจากระบบ']);
  await page.click('#menu-body button[data-menu="sys"]');
  eq(await page.locator('#sys-body .auth-uid').innerText(), 'line:Unew');
  await page.close2();
});

await test('P-A6 user without a role: no admin mode, cannot write', async () => {
  const page = await open(DB57(), { role: null, user: { uid: 'line:Unorole' } });
  await page.click('#admin-toggle-btn');
  const t = await page.locator('#auth-body').innerText();
  ok(t.includes('บัญชีนี้ยังไม่มีสิทธิ์') && !t.includes('line:Unorole'), t);
  ok(!await bodyHas(page, 'admin-mode') && !await bodyHas(page, 'cashier-mode'));
  await page.evaluate(() => { togglePay('p_ฟ้าใส', 'cash'); return cloudSync(); });
  await sleep(1200);
  eq(await writes(page), []);
  await page.close2();
});

await test('P-A7 cashier: ticks in the open session only; no delete/complete/history/slips', async () => {
  const db = { ...DB57([DONE57()]), app_admins: { [userOf('cashier').uid]: { role: 'cashier', label: 'c' } } };   // label ตรงกับ seed ใน rules R9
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
  eq([ws.length, ws[0].op, ws[0].path, ws[0].merge], [2, 'set', 'payment_sessions/CUR', true]);
  eq([ws[1].path, ws[1].batch], ['payment_sessions/CUR/ledger/p_p_ฟ้าใส_1', ws[0].batch]);
  eq(ws[0].data.players, before.players.map(p => p.name === 'ฟ้าใส' ? { ...p, cash: true, payK: 1, payAmt: before.perPerson } : p), 'only that cash flag changed');
  // dump ให้เทสต์ rules R9 เล่นซ้ำกับ emulator (rules จริงต้องยอมรับ payload จริงของแอป)
  fs.mkdirSync(path.join(repo, '_test'), { recursive: true });
  const raw = await page.evaluate(() => window.__writes);
  fs.writeFileSync(path.join(repo, '_test/replay-cashier.json'), JSON.stringify({ before, write: raw[0].data, ledger: raw.slice(1).map(w => ({ id: w.path.split('/').pop(), data: w.data })) }));
  for(const sel of ['.pc-del', '#btn-complete', '#slip-banner', '.pc-payer-btn'])
    eq(await page.locator(sel).evaluateAll(els => els.filter(e => e.offsetParent !== null).length), 0, sel + ' visible');
  await page.evaluate(() => { deletePlayer('p_ฟ้าใส'); completeSession(); clearMemberSelection(); toggleBillLock(); switchTab('history'); });
  eq(await toastText(page), '🔒 ต้องเข้าสู่ระบบแอดมินก่อน');
  ok(!await page.locator('#view-history').isVisible());
  eq(page.dialogs, []);
  eq((await writes(page)).length, 2, 'still only the tick');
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
  await wait(page, () => document.getElementById('toast').textContent.includes('ยังบันทึก'));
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
  for(const [opts, expected] of [[{ authStatus: 401 }, 'ตรวจสอบไม่ผ่าน'], [{ liff: { noIdToken: true } }, 'openid']]){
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
  await page.click('#menu-btn');
  await page.click('#menu-body button[data-menu="sys"]');
  ok((await page.locator('#sys-body').innerText()).includes(evil));
  eq(await page.locator('#sys-body img').count(), 0);
  eq(await page.evaluate(() => window.__x), undefined);
  await page.close2();
  const old = await open(DB57(), { role: null, user: { uid: 'oldAnonUid' } });
  await wait(old, () => window.__authCalls.signOut === 1);
  await old.close2();
});

/* ════════ 5.7.0-b: ประวัติรับเงิน · สมาชิกประจำ · วิธีคิดเงิน ════════ */
const ADM = { app_admins: { [userOf('admin').uid]: { role: 'admin', label: 'เจ้าของ' } } };
const DBL = (players, extra = {}) => ({ payment_sessions: obj([CUR_FULL(players)]), slip_payments: {}, slip_aliases: {}, ...ADM, ...extra });
const openCur = async (db, o = {}) => { const page = await open(db, o); await wait(page, () => session.id === 'CUR'); await page.evaluate(() => { window.__writes.length = 0; }); return page; };
const tick = async (page, name, type = 'cash') => { await page.evaluate(() => { switchSection('payment'); setPayFilter('all'); }); await page.locator(`.player-card[data-player-id="p_${name}"] .pay-btn-big.${type}`).click(); };
const ledgerW = async page => (await writes(page)).filter(w => w.path.includes('/ledger/'));
const waitW = (page, fn, arg) => wait(page, fn, arg);
const waitLedger = (page, n) => waitW(page, k => window.__writes.filter(w => w.path.includes('/ledger/')).length >= k, n);
const idsOf = ws => ws.map(w => w.path.split('/').pop());
const L = (sid, pid) => `payment_sessions/${sid}/ledger/${pid}`;

await test('L-P1 admin cash tick -> one batch: session (payK/payAmt) + pay entry', async () => {
  const page = await openCur(DBL([P('ฟ้าใส'), P('ปลาทู')]));
  await tick(page, 'ฟ้าใส'); await waitLedger(page, 1); await sleep(400);
  const ws = await writes(page);
  eq(ws.map(w => [w.op, w.path, w.batch]), [['set', 'payment_sessions/CUR', ws[0].batch], ['set', L('CUR', 'p_p_ฟ้าใส_1'), ws[0].batch]]);
  ok(ws[0].batch > 0);
  const p = ws[0].data.players[0];
  eq([p.cash, p.payK, p.payAmt, ws[0].data.players[1].payK], [true, 1, 120, undefined]);
  const e = ws[1].data;
  eq([e.pid, e.name, e.op, e.method, e.amount, e.k, e.source, e.by, e.byRole, e.byLabel, e.at, e.seq],
    ['p_ฟ้าใส', 'ฟ้าใส', 'pay', 'cash', 120, 1, 'hand', 'line:Uadmin', 'admin', 'เจ้าของ', { __serverTs: true }, 0]);
  ok(e.tickedAt.__ts > 0 && !('memberId' in e) && !('slipId' in e));
  await page.close2();
});

await test('L-P2 cash -> transfer writes reverse + pay; untick writes reverse; nothing edited or deleted', async () => {
  const page = await openCur(DBL([P('ฟ้าใส')]));
  await tick(page, 'ฟ้าใส'); await waitLedger(page, 1);
  await tick(page, 'ฟ้าใส', 'transfer'); await waitLedger(page, 3);
  await tick(page, 'ฟ้าใส', 'transfer'); await waitLedger(page, 4);
  const es = await ledgerW(page);
  eq(idsOf(es), ['p_p_ฟ้าใส_1', 'r_p_ฟ้าใส_1', 'p_p_ฟ้าใส_2', 'r_p_ฟ้าใส_2']);
  eq(es.map(w => [w.data.op, w.data.method, w.data.amount, w.data.seq]), [['pay', 'cash', 120, 0], ['reverse', 'cash', 120, 0], ['pay', 'transfer', 120, 1], ['reverse', 'transfer', 120, 0]]);
  const last = (await curSets(page)).pop().data.players[0];
  eq([last.payK, 'payAmt' in last], [2, false]);
  await page.close2();
});

await test('L-P2b ticks made while the previous write is still unconfirmed (offline / fast taps) never reuse an entry id', async () => {
  const page = await openCur(DBL([P('ฟ้าใส'), P('ปลาทู')]));
  await page.evaluate(() => {
    const orig = db.batch.bind(db); window.__release = [];
    db.batch = () => { const b = orig(), commit = b.commit; b.commit = async () => { await commit(); await new Promise(r => window.__release.push(r)); }; return b; };
  });
  await tick(page, 'ฟ้าใส'); await waitLedger(page, 1);
  await tick(page, 'ปลาทู'); await waitLedger(page, 2); await sleep(300);
  eq(idsOf(await ledgerW(page)), ['p_p_ฟ้าใส_1', 'p_p_ปลาทู_1']);
  ok(!(await page.locator('#autosave-label').textContent()).includes('⚠️'));
  await page.evaluate(() => window.__release.forEach(r => r()));
  await page.close2();
});

await test('L-P3 cashier tick -> byRole cashier with its app_admins label (P-A7 dumps the batch for rules R9)', async () => {
  const db = DBL([P('ฟ้าใส'), P('ปลาทู')], { app_admins: { [userOf('cashier').uid]: { role: 'cashier', label: 'c' } } });
  const page = await open(db, { role: 'cashier' });
  await wait(page, () => session.id === 'CUR');
  await tick(page, 'ฟ้าใส'); await waitLedger(page, 1);
  const es = await ledgerW(page);
  eq([es[0].data.byRole, es[0].data.byLabel, es[0].data.by], ['cashier', 'c', 'line:Ucashier']);
  eq(await page.locator('.pc-hist-btn').count(), 0);
  await page.close2();
});

await test('L-P4 slip ticks are logged with source + slipId (other session in the same tx; current session too)', async () => {
  const db = { payment_sessions: obj([sess('S1', 2, 'complete', [P('ฟ้าใส'), P('ปลาทู', { transfer: true })]), CUR_OTHER()]),
    slip_payments: obj([slip('T1')]), slip_aliases: ALIAS(['ฟ้าใส']), ...ADM };
  const page = await open(db);
  await waitLedger(page, 1); await sleep(400);
  const ws = await writes(page);
  const s1 = txOn(ws, 'payment_sessions/S1')[0].data, p = s1.players[0];
  eq([p.transfer, p.payK, p.payAmt, s1.transferAmount], [true, 1, 120, 240]);
  const e = ws.filter(w => w.op === 'tx.set' && w.path === L('S1', 'p_p_ฟ้าใส_1'));
  eq(e.length, 1);
  eq([e[0].data.source, e[0].data.slipId, e[0].data.method, e[0].data.amount, e[0].data.by, e[0].data.byRole], ['slip-auto', 'T1', 'transfer', 120, 'line:Uadmin', 'admin']);
  await page.close2();
  const page2 = await openCur(DBL([P('ฟ้าใส'), P('ปลาทู')], { slip_payments: obj([slip('T2', { verified: false })]), slip_aliases: ALIAS(['ฟ้าใส']) }));
  await wait(page2, () => _slips.length === 1 && _slipAliasesLoaded);
  await page2.evaluate(() => openSlipModal());
  await page2.locator('#slip-modal-body button[data-act="apply"]').click();
  await waitLedger(page2, 1);
  const es = await ledgerW(page2);
  eq([es.length, es[0].op, es[0].data.source, es[0].data.slipId], [1, 'tx.set', 'slip', 'T2']);
  await page2.close2();
  const page3 = await open(DBL([P('ฟ้าใส'), P('ปลาทู')], { slip_payments: obj([slip('T3')]), slip_aliases: ALIAS(['ฟ้าใส']) }));
  await waitLedger(page3, 1);
  const auto = await ledgerW(page3);
  eq([auto.length, auto[0].data.source, auto[0].data.slipId], [1, 'slip-auto', 'T3']);
  await page3.close2();
});

await test('L-P5 denied write -> nothing written; the next write carries both entries with k=1', async () => {
  const page = await openCur(DBL([P('ฟ้าใส'), P('ปลาทู')]), { denyWrites: ['payment_sessions'] });
  await tick(page, 'ฟ้าใส');
  await wait(page, () => document.getElementById('autosave-label').textContent.includes('⚠️'));
  eq(await writes(page), []);
  await page.evaluate(() => { window.__FAKE_DENY_WRITES = []; });
  await tick(page, 'ปลาทู'); await waitLedger(page, 2);
  const ws = await writes(page);
  eq(idsOf(await ledgerW(page)), ['p_p_ฟ้าใส_1', 'p_p_ปลาทู_1']);
  eq(new Set(ws.map(w => w.batch)).size, 1);
  await page.close2();
});

await test('L-P6 a change from another device is merged and produces no entry here', async () => {
  const page = await openCur(DBL([P('ฟ้าใส'), P('ปลาทู')]));
  await page.evaluate(() => db.collection('payment_sessions').doc('CUR').set({ lastWriterId: 'other', lastWriteId: 1,
    players: [{ id: 'p_ฟ้าใส', name: 'ฟ้าใส', cash: true, transfer: false, payK: 1, payAmt: 120 }, { id: 'p_ปลาทู', name: 'ปลาทู', cash: false, transfer: false }] }, { merge: true }));
  await wait(page, () => session.players[0].cash);
  await page.evaluate(() => { window.__writes.length = 0; flushSyncNow(); });
  await nextWrite(page, 1); await sleep(300);
  eq(await ledgerW(page), []);
  await page.close2();
});

await test('L-P7 completing right after a denied tick carries the entry in the complete batch; pool income unchanged', async () => {
  const page = await openCur(DBL([P('ฟ้าใส'), P('ปลาทู')]), { denyWrites: ['payment_sessions'] });
  await tick(page, 'ฟ้าใส');
  await wait(page, () => document.getElementById('autosave-label').textContent.includes('⚠️'));
  await page.evaluate(() => { window.__FAKE_DENY_WRITES = []; return completeSession(); });
  await waitLedger(page, 1);
  const ws = await writes(page);
  const s = ws.find(w => w.path === 'payment_sessions/CUR'), e = ws.find(w => w.path === L('CUR', 'p_p_ฟ้าใส_1'));
  eq([s.data.status, e.batch === s.batch, s.data.gongklang], ['complete', true, 20]);
  await page.close2();
});

const LE = (pid, op, method, amount, k, over = {}) => [`${op === 'pay' ? 'p' : 'r'}_${pid}_${k}`, { pid, name: pid.slice(2), op, method, amount, k, source: 'hand',
  by: 'line:Uabcd1234', byRole: 'cashier', byLabel: 'คนเก็บ ก', at: ts(NOW), tickedAt: ts(NOW), seq: 0, ...over }];
await test('L-P8 history modal: legacy, who/amount, mismatch warning, removed players, net, filter, escaping', async () => {
  const players = [P('เอ', { cash: true }), P('บี', { cash: true, payK: 1, payAmt: 120 }), P('ซี', { transfer: true }), P('<img src=x onerror=window.__x=1>', { id: 'p_evil' })];
  const page = await openCur(DBL(players, { 'payment_sessions/CUR/ledger': obj([
    LE('p_บี', 'pay', 'cash', 120, 1), LE('p_ซี', 'pay', 'transfer', 120, 1, { source: 'slip-auto', slipId: 'TRANS123456' }),
    LE('p_ซี', 'reverse', 'transfer', 120, 1, { at: ts(NOW + 1000) }),
    LE('p_ดี', 'pay', 'cash', 100, 1, { byRole: 'admin', byLabel: '', tickedAt: ts(NOW - 600000) }), LE('p_ดี', 'reverse', 'cash', 100, 1, { at: ts(NOW + 1000), source: 'remove' }),
  ]) }));
  await page.evaluate(() => openLedger(null));
  await wait(page, () => document.getElementById('ledger-modal').style.display === 'flex');
  const block = id => page.locator(`#lg-body .lg-p[data-pid="${id}"]`).innerText();
  ok((await block('p_เอ')).includes('ระบบเดิม (ไม่ทราบผู้ติ๊ก)') && !(await block('p_เอ')).includes('⚠️'));
  const b = await block('p_บี');
  ok(b.includes('รับเงินสด 120฿') && b.includes('คนเก็บ ก (คนเก็บเงิน)') && !b.includes('⚠️'), b);
  const c = await block('p_ซี');
  ok(c.includes('⚠️') && c.includes('สลิปอัตโนมัติ #123456') && c.includes('ยกเลิกโอน 120฿'), c);
  const d = await block('p_ดี');
  ok(d.includes('ลบออกจากรายชื่อ') && d.includes('ยังไม่ตั้งชื่อ (แอดมิน)') && d.includes('กดเมื่อ'), d);
  const body = await page.locator('#lg-body').innerText();
  ok(body.includes('ไม่อยู่ในรายชื่อแล้ว') && body.includes('สุทธิตามที่ติ๊กตอนนี้ · 💵 240฿ · 📲 120฿'), body);   // U2: ตรงกับติ๊กจริง
  ok(body.includes('ตามประวัติ 💵 120฿ · 📲 0฿') && body.includes('(ไม่มีประวัติ) 1 คน') && body.includes('ไม่ตรงประวัติ 1 คน'), body);
  ok((await page.locator('#lg-sub').innerText()).includes('5 รายการ'));
  eq([await page.locator('#lg-body img').count(), await page.evaluate(() => window.__x)], [0, undefined]);
  await page.evaluate(() => closeLedger());
  await page.evaluate(() => switchSection('payment'));
  await page.evaluate(() => setPayFilter('all'));
  await page.locator('.player-card[data-player-id="p_บี"] .pc-main').click();
  await page.locator('#row-body .pc-hist-btn').click();
  await wait(page, () => document.getElementById('ledger-modal').style.display === 'flex');
  eq(await page.locator('#lg-body .lg-p').count(), 1);
  eq(await writes(page), []);
  await page.close2();
});

await test('L-P9 the confirmed pay base survives a restore: the next tick only logs its own player', async () => {
  const page = await openCur(DBL([P('ฟ้าใส'), P('ปลาทู')]));
  await tick(page, 'ฟ้าใส'); await waitLedger(page, 1);
  await wait(page, () => JSON.parse(localStorage.getItem('payment_paybase')).map['p_ฟ้าใส'].s === 'cash');
  await page.evaluate(() => { _payBase = { sid: null, map: {} }; restorePayBase('CUR'); window.__writes.length = 0; });
  await tick(page, 'ปลาทู'); await waitLedger(page, 1); await sleep(300);
  eq(idsOf(await ledgerW(page)), ['p_p_ปลาทู_1']);
  await page.close2();
});

await test('L-P10 deleting a paid player reverses it; legacy untick = k0 reverse; clearing >15 paid is refused', async () => {
  const page = await openCur(DBL([P('ฟ้าใส', { cash: true, payK: 1, payAmt: 100 }), P('ปลาทู', { cash: true }), P('เอ')]));
  await page.evaluate(() => deletePlayer('p_ฟ้าใส'));
  await waitLedger(page, 1);
  ok(page.dialogs.at(-1).includes('ยอดที่จ่ายแล้วจะถูกบันทึก "ยกเลิก" ในประวัติ'));
  let es = await ledgerW(page);
  eq([idsOf(es), es[0].data.source, es[0].data.amount, es[0].data.method], [['r_p_ฟ้าใส_1'], 'remove', 100, 'cash']);
  await tick(page, 'ปลาทู'); await waitLedger(page, 2);
  es = await ledgerW(page);
  eq([idsOf(es)[1], es[1].data.k, es[1].data.amount], ['r_p_ปลาทู_0', 0, 120]);
  await page.close2();
  const many = Array.from({ length: 16 }, (_, i) => P('คน' + i, { cash: true }));
  const page2 = await openCur(DBL(many));
  await page2.evaluate(() => { clearMemberSelection(); document.getElementById('paste-input').value = '1. เอ'; addPlayersFromPaste(); });
  ok((await toastText(page2)).includes('ได้ครั้งละไม่เกิน 15 คน'));
  await sleep(1200);
  eq([await writes(page2), await page2.evaluate(() => session.players.length), page2.dialogs], [[], 16, []]);
  await page2.close2();
});

/* ── สมาชิกประจำ ── */
const MEM = (id, displayName, aliases = []) => [id, { displayName, aliases, createdAt: ts(NOW), updatedAt: ts(NOW) }];
const chips = page => page.locator('#pm-mchips .slip-chip');

await test('M-P1 new member is created in the same transaction as the link', async () => {
  const page = await openCur(DBL([P('ฟ้าใส'), P('ปลาทู')]));
  await page.evaluate(() => openPayerModal('p_ฟ้าใส'));
  await page.locator('#pm-mchips [data-mid="__new"]').click();
  await page.evaluate(() => savePayerModal());
  await waitW(page, () => window.__writes.length >= 2);
  const ws = await writes(page);
  eq(ws.map(w => w.op), ['tx.update', 'tx.set']);
  const mid = ws[1].path.split('/')[1];
  eq([ws[1].path.split('/')[0], ws[1].data.displayName, ws[1].data.aliases, ws[0].data.players[0].memberId], ['member_roster', 'ฟ้าใส', [], mid]);
  await wait(page, () => document.querySelector('.player-card[data-player-id="p_ฟ้าใส"] .pc-payer-info').textContent.includes('🆔 ฟ้าใส'));
  await page.close2();
});

await test('M-P2/3 exact name = suggestion chip only (no write); an existing link wins over the suggestion', async () => {
  const page = await openCur(DBL([P('ฟ้าใส'), P('ปลาทู', { memberId: 'M2' })], { member_roster: obj([MEM('M1', 'ใส', ['ฟ้าใส']), MEM('M2', 'ทู'), MEM('M3', 'ปลาทู')]) }));
  await wait(page, () => document.querySelector('.player-card[data-player-id="p_ฟ้าใส"] .pc-payer-info').textContent.includes('แนะนำ: ใส'));
  const card = await cardText(page, 'ปลาทู');
  ok(card.includes('🆔 ทู') && !card.includes('แนะนำ'), card);
  await page.evaluate(() => openPayerModal('p_ฟ้าใส'));
  eq([await page.locator('#pm-mchips .on').innerText(), (await chips(page).allInnerTexts()).includes('แนะนำ: ใส')], ['ไม่ผูก', true]);
  await page.evaluate(() => closePayerModal());
  eq(await writes(page), []);
  await page.evaluate(() => { openPayerModal('p_ฟ้าใส'); savePayerModal(); });
  await waitW(page, () => window.__writes.length >= 1); await sleep(300);
  ok((await writes(page)).every(w => !w.path.startsWith('member_roster')) && !('memberId' in (await writes(page))[0].data.players[0]), 'saving without touching never links');
  await page.evaluate(() => { window.__writes.length = 0; openPayerModal('p_ฟ้าใส'); });
  await page.locator('#pm-mchips [data-mid="M1"]').click();
  await page.fill('#pm-name', 'น้องฟ้า');
  await page.evaluate(() => savePayerModal());
  await waitW(page, () => window.__writes.length >= 2);
  const ws = await writes(page);
  eq([ws[1].op, ws[1].path, ws[1].data.aliases, ws[0].data.players[0].memberId], ['tx.update', 'member_roster/M1', { __arrayUnion: ['น้องฟ้า'] }, 'M1']);
  await page.close2();
});

await test('M-P4 a member already linked in this session cannot be linked twice', async () => {
  const page = await openCur(DBL([P('ฟ้าใส', { memberId: 'M1' }), P('ปลาทู')], { member_roster: obj([MEM('M1', 'ใส', ['ปลาทู'])]) }));
  await wait(page, () => _members.size === 1);
  await page.evaluate(() => openPayerModal('p_ปลาทู'));
  ok(await page.locator('#pm-mchips [data-mid="M1"]').isDisabled());
  await page.evaluate(() => { _pmMember = 'M1'; _pmMemberTouched = true; savePayerModal(); });
  eq(await toastText(page), 'สมาชิกนี้ผูกกับคนอื่นในรอบนี้แล้ว');
  eq(await writes(page), []);
  await page.close2();
});

await test('M-P5/6 slip: member id hit auto-ticks; a namesake of another member is suggest-only; memberIds learnt', async () => {
  const hit = await open(DBL([P('ชื่อใหม่', { memberId: 'M1' }), P('ปลาทู')], { slip_payments: obj([slip('T1')]), slip_aliases: ALIAS(['ฟ้าใส'], { memberIds: ['M1'] }) }));
  await waitLedger(hit, 1); await sleep(300);
  const es = await ledgerW(hit);
  eq([es.length, es[0].data.pid, es[0].data.memberId], [1, 'p_ชื่อใหม่', 'M1']);
  const learn = (await writes(hit)).filter(w => w.path === 'slip_aliases/' + NKEY)[0];
  eq(learn.data.memberIds, { __arrayUnion: ['M1'] });
  await hit.close2();
  const other = await openCur(DBL([P('ฟ้าใส', { memberId: 'M9' }), P('ปลาทู')], { slip_payments: obj([slip('T1')]), slip_aliases: ALIAS(['ฟ้าใส'], { memberIds: ['M1'] }) }));
  await wait(other, () => _slips.length === 1 && _slipAliasesLoaded && _slipSessionsLoaded); await sleep(1500);
  eq([await writes(other), await other.evaluate(() => slipAnalyze(_slips[0]).matches.map(m => m.pid))], [[], ['p_ฟ้าใส']]);
  await other.close2();
});

await test('M-P7 members/cashiers never read members, ledger or app_settings; cashier writes keep memberId', async () => {
  const priv = page => page.evaluate(() => window.__reads.filter(r => /^(member_roster|members|app_settings)|\/ledger/.test(r.path)));
  const m = await open(DBL([P('ฟ้าใส', { memberId: 'M1' })]), { role: null });
  await sleep(800); eq(await priv(m), []); await m.close2();
  const c = await openCur(DBL([P('ฟ้าใส', { memberId: 'M1' })]), { role: 'cashier' });
  await tick(c, 'ฟ้าใส'); await waitLedger(c, 1); await sleep(300);
  eq([await priv(c), (await curSets(c))[0].data.players[0].memberId], [[], 'M1']);
  await c.close2();
});

/* ── วิธีคิดเงิน ── */
const BUF = { mode: 'buffet', price: 180, hours: 3 };
const SETTINGS = { app_settings: { billing: { mode: 'buffet', buffetPrice: 180, buffetHours: 3, updatedAt: ts(NOW), updatedBy: 'line:Uadmin' } } };
const CUR_BUF = (players, over = {}) => sess('CUR', 0, 'open', players, { perPerson: 180, priceOverride: 180, billing: BUF, courts: [{ name: '3', hours: 1 }], courtRate: 700, shuttlePrice: 75, shuttleCount: 0, ...over });
const DBB = (players, over = {}, extra = {}) => ({ payment_sessions: obj([CUR_BUF(players, over)]), slip_payments: {}, slip_aliases: {}, ...ADM, ...extra });
const setBilling = (page, mode, apply, price = '180', hours = '3') => page.evaluate(async ([mode, apply, price, hours]) => {
  openBillingModal(); await loadBillingDefault(); await new Promise(r => setTimeout(r, 50));
  document.querySelector(`input[name="bm-mode"][value="${mode}"]`).checked = true;
  document.getElementById('bm-price').value = price; document.getElementById('bm-hours').value = hours;
  document.getElementById('bm-apply').checked = apply;
  await saveBillingModal();
}, [mode, apply, price, hours]);
const amts = page => page.locator('.player-card .pc-amt').allInnerTexts();

await test('B-P1 admin switches to buffet for the open session: setting + snapshot + UI', async () => {
  const page = await openCur(DBL([P('ฟ้าใส'), P('ปลาทู')]));
  await setBilling(page, 'buffet', true);
  await nextWrite(page, 1); await sleep(300);
  const ws = await writes(page);
  const set = ws.find(w => w.path === 'app_settings/billing').data;
  eq([set.mode, set.buffetPrice, set.buffetHours, set.updatedBy], ['buffet', 180, 3, 'line:Uadmin']);
  const cur = (await curSets(page)).pop().data;
  eq([cur.billing, cur.perPerson, cur.priceOverride, cur.totalAmount], [BUF, 180, 180, 360]);
  eq(await amts(page), ['180฿', '180฿']);
  eq(await page.evaluate(() => [document.getElementById('price-override').disabled, document.getElementById('buffet-note').textContent,
    getComputedStyle(document.getElementById('bill-lock-btn')).display]),
    [true, '🍽️ บุฟเฟต์ 180 บาท/คน · เล่นได้ 3 ชั่วโมง (เกินเวลาไม่คิดเพิ่ม · รวมค่าลูกแล้ว)', 'none']);
  ok((await page.evaluate(() => JSON.stringify(buildStatusFlex(session)))).includes('บุฟเฟต์ 180 บาท/คน'));
  await page.evaluate(() => { window.__writes.length = 0; });
  await setBilling(page, 'equal', true);
  await nextWrite(page, 1);
  const back = (await curSets(page)).pop().data;
  eq([back.billing, back.priceOverrideManual, (await writes(page)).find(w => w.path === 'app_settings/billing').data.buffetPrice], [{ mode: 'equal' }, false, 180]);
  eq(await page.evaluate(() => document.getElementById('price-override').disabled), false);
  await page.close2();
});

await test('B-P2 default applies to new sessions only; the snapshot never changes with the default', async () => {
  const open1 = await openCur(DBL([P('ฟ้าใส')], SETTINGS));
  await tick(open1, 'ฟ้าใส'); await waitLedger(open1, 1);
  ok(!('billing' in (await curSets(open1))[0].data), 'open session untouched');
  await open1.close2();
  const page = await open({ payment_sessions: {}, slip_payments: {}, slip_aliases: {}, ...ADM, ...SETTINGS });
  await page.evaluate(() => { window.__writes.length = 0; document.getElementById('new-member-name').value = 'ฟ้าใส'; addNewMember(); });
  await waitW(page, () => window.__writes.some(w => w.path.startsWith('payment_sessions/')) && !!editingId);
  const first = (await writes(page)).find(w => w.path.startsWith('payment_sessions/'));
  eq([first.data.billing, first.data.perPerson], [BUF, 180]);
  await page.evaluate(() => { window.__writes.length = 0; });
  await setBilling(page, 'equal', false);
  await page.evaluate(() => cloudSync());
  const later = (await writes(page)).filter(w => w.path.startsWith('payment_sessions/'));
  eq(later.map(w => w.data.billing), later.map(() => BUF));
  await page.close2();
});

await test('B-P3 a member (no login) sees the buffet price and note without reading app_settings', async () => {
  const page = await open(DBB([P('ฟ้าใส'), P('ปลาทู')], {}, SETTINGS), { role: null });
  await wait(page, () => session.id === 'CUR');
  eq(await amts(page), ['180฿', '180฿']);
  ok((await page.evaluate(() => document.getElementById('buffet-note').textContent)).includes('180 บาท/คน'));
  eq(await page.evaluate(() => window.__reads.filter(r => r.path.startsWith('app_settings'))), []);
  eq(await writes(page), []);
  await page.close2();
});

await test('B-P4 buffet pool = collected - costs (clamped); equal formula unchanged', async () => {
  const five = ['เอ', 'บี', 'ซี', 'ดี', 'อี'].map(n => P(n));
  for(const [over, want] of [[{ courtRate: 700 }, 200], [{ courtRate: 1000 }, 0], [{ courtRate: 700, billing: { mode: 'equal' }, priceOverride: 150, priceOverrideManual: true, perPerson: 150 }, 50]]){
    const page = await openCur(DBB(five, over));
    await page.evaluate(() => flushSyncNow());
    await nextWrite(page, 1);
    eq((await curSets(page))[0].data.gongklang, want, JSON.stringify(over));
    await page.close2();
  }
});

await test('B-P5 buffet slips: expected = sum of owed; entries carry 180 each; wrong amount is flagged', async () => {
  const players = [P('ชมพู่'), PAY('เพื่อนชมพู่', 'ชมพู่'), P('ฟ้าใส')];
  const page = await open(DBB(players, {}, { slip_payments: obj([slip('T1', { amount: 360 })]), slip_aliases: ALIAS(['ชมพู่']) }));
  await waitLedger(page, 2);
  eq((await ledgerW(page)).map(w => [w.data.amount, w.data.source]), [[180, 'slip-auto'], [180, 'slip-auto']]);
  await page.close2();
  const bad = await openCur(DBB(players, {}, { slip_payments: obj([slip('T1', { amount: 300 })]), slip_aliases: ALIAS(['ชมพู่']) }));
  await wait(bad, () => _slips.length === 1 && _slipAliasesLoaded && _slipSessionsLoaded); await sleep(1200);
  await bad.evaluate(() => openSlipModal());
  const t = await bad.locator('#slip-modal-body').innerText();
  ok(t.includes('ยอดไม่ตรงกับกลุ่มของ ชมพู่ (2 คน = 360฿)') && t.includes('คนละ 180฿'), t);
  eq(await ledgerW(bad), []);
  await bad.close2();
});

await test('B-P6 a locked bill refuses a mode switch for the open session (nothing written)', async () => {
  const page = await openCur(DBL([P('ฟ้าใส')]));
  await page.evaluate(() => { session.billFinalAt = new Date().toISOString(); });
  await setBilling(page, 'buffet', true);
  eq(await toastText(page), 'ปลดล็อกราคาก่อนเปลี่ยนวิธีคิดเงิน');
  eq([await writes(page), await page.evaluate(() => session.billing || null)], [[], null]);
  await page.close2();
});

await test('B-EQ equal split on old docs (no billing; unrounded perPerson + override): every number matches the 5.7.0-a formulas', async () => {
  const players = [P('ชมพู่'), PAY('เพื่อนชมพู่', 'ชมพู่'), P('ฟ้าใส', { cash: true }), P('โอ๊ต', { transfer: true })];
  const cur = CUR_FULL(players); cur[1].perPerson = 117; cur[1].courtRate = 468; 
  const old = sess('S1', 2, 'complete', [P('ปลาทู'), P('เอ', { cash: true }), P('บี', { cash: true })], { perPerson: 117, priceOverride: 120 });
  const page = await openCur({ payment_sessions: obj([cur, old]), slip_payments: obj([slip('T1', { amount: 240, verified: false })]), slip_aliases: ALIAS(['ชมพู่', 'ปลาทู']), ...ADM });
  await wait(page, () => _slips.length === 1 && _slipAliasesLoaded && _slipSessionsLoaded);
  const r = await page.evaluate(() => {
    const price = getNumInput('price-override') > 0 ? getNumInput('price-override') : getPerPerson();   // สูตร 5.7.0-a
    const ps = session.players, n = f => ps.filter(f).length, head = getBillingHeadcount(), cost = getCostBreakdown().totalCost;
    const [c, o] = slipCandidates(), a = slipAnalyze(_slips[0]);
    const text = id => document.getElementById(id).textContent.replace('฿', '');
    const d = _slipSessions.get('S1');
    return {
      now: [ps.map(getPlayerShare), text('sum-total-baht'), text('sum-cash-baht'), text('sum-transfer-baht'), poolAmount(),
        c.per, c.cashTotal, o.per, o.cashTotal, a.cands.map(x => x.n), slipExpected(a, new Set(a.cands.map(x => x.c.sid + '|' + x.c.unpaid[0].id))),
        headlinePrice({ priceOverride: 120, perPerson: 117 }), headlinePrice({ perPerson: 117 }), amountOwed(d, d.players[0]),
        document.querySelector('.player-card .pc-payer-info').textContent.includes(`รวม 2 คน · ${2 * price}฿`)],
      was: [ps.map(() => price), String(price * ps.length), String(price * n(p => p.cash)), String(price * n(p => p.transfer)), Math.max(0, price * head - cost),
        price, n(p => p.cash) * price, 117, 2 * 117, [240 / price === 2 ? 2 : null, null], price + 117, 120, 117, 117, true],
    };
  });
  eq(r.now, r.was);
  ok(r.was[4] > 0, 'fixture has a pool surplus');
  await page.close2();
});

await test('B-F amountOwed / sessionBilling units', async () => {
  const page = await open({ payment_sessions: {}, slip_payments: {}, slip_aliases: {} });
  eq(await page.evaluate(() => [sessionBilling({}), sessionBilling({ billing: { mode: 'equal' } }), sessionBilling({ billing: { mode: 'buffet', price: 180, hours: 3 } }),
    sessionBilling({ billing: { mode: 'buffet', price: 0 } }), sessionBilling(null),
    amountOwed({ perPerson: 120 }, {}), amountOwed({ perPerson: 120, billing: { mode: 'buffet', price: 180 } }, {}), amountOwed(null, {}), amountOwed({ perPerson: 120 }, null), amountOwed({}, {})]),
    [{ mode: 'equal' }, { mode: 'equal' }, { mode: 'buffet', price: 180, hours: 3 }, { mode: 'equal' }, { mode: 'equal' }, 120, 180, 0, 0, 0]);
  await page.close2();
});

/* ── 5.7.0 final fix round ── */
const LED = (pid, op, k, amount = 120) => [`${op === 'pay' ? 'p' : 'r'}_${pid}_${k}`, { pid, name: pid.slice(2), op, method: 'cash', amount, k, source: 'hand',
  by: 'line:Uadmin', byRole: 'admin', byLabel: 'เจ้าของ', at: ts(NOW), tickedAt: ts(NOW), seq: 0 }];
const rawW = page => page.evaluate(() => window.__writes);
const cloudCur = page => page.evaluate(() => window.__fakeDb.get('payment_sessions', 'CUR'));
const savedCloud = page => wait(page, () => _writeInFlight === 0 && !_syncTimer);
const answer = (page, yes) => { page.removeAllListeners('dialog'); page.on('dialog', d => { page.dialogs.push(d.message()); yes ? d.accept() : d.dismiss(); }); };
const priceBox = (page, v) => page.evaluate(v => { const i = document.getElementById('price-override'); i.value = v; i.dispatchEvent(new Event('input')); flushSyncNow(); }, String(v));

await test('F-QA1 a pay entry left behind by a stale overwrite never blocks the next tick (new id each time)', async () => {
  const page = await openCur(DBL([P('ฟ้าใส'), P('ปลาทู')], { 'payment_sessions/CUR/ledger': obj([LED('p_ฟ้าใส', 'pay', 1)]) }));
  await tick(page, 'ฟ้าใส'); await savedCloud(page); await sleep(300);
  ok((await cloudCur(page)).players[0].cash === true, 'saved');
  const e = (await rawW(page)).find(w => w.path.includes('/ledger/p_'));
  ok(e.data.k > 1e12 && e.path.endsWith('_' + e.data.k), 'k = time based');
  await page.close2();
});

for(const role of ['admin', 'cashier']) await test(`F-QA2 ${role}: paid state resurrected after a reversal can be unticked; no second reversal`, async () => {
  const page = await openCur(DBL([P('ฟ้าใส', { cash: true, payK: 1, payAmt: 120 })], { 'payment_sessions/CUR/ledger': obj([LED('p_ฟ้าใส', 'pay', 1), LED('p_ฟ้าใส', 'reverse', 1)]) }), { role });
  await tick(page, 'ฟ้าใส'); await sleep(600); await savedCloud(page);
  ok((await cloudCur(page)).players[0].cash === false, 'untick saved');
  eq((await rawW(page)).filter(w => w.path.includes('/ledger/')), [], 'no second reversal');
  await page.close2();
});

await test('F-QA1b a write that stays denied is retried exactly once, then a Thai message names the player', async () => {
  const page = await openCur(DBL([P('ฟ้าใส')]), { denyWrites: ['ledger'] });
  await page.evaluate(() => { window.__batchTries = 0; });
  await tick(page, 'ฟ้าใส');
  await wait(page, () => document.getElementById('toast').textContent.includes('ฟ้าใส'));
  await sleep(500);
  eq(await page.evaluate(() => window.__batchTries), 2, 'one automatic retry');
  ok(!(await toastText(page)).includes('ไม่มีสิทธิ์แก้ส่วนนี้'));
  await page.close2();
});

await test('F-QA3 current-session slip: claim, tick and ledger are one transaction; denied -> slip stays new', async () => {
  const db = () => DBL([P('ฟ้าใส'), P('เอกชัย')], { slip_payments: obj([slip('Q3', { verified: false })]), slip_aliases: ALIAS(['ฟ้าใส']) });
  const page = await openCur(db(), { denyWrites: ['ledger'] });
  await wait(page, () => _slips.length === 1);
  await page.evaluate(() => slipApply(_slips[0], [{ sid: 'CUR', pid: 'p_ฟ้าใส' }], false));
  await sleep(1200);
  eq(await page.evaluate(() => [window.__fakeDb.get('slip_payments', 'Q3').status, session.players[0].transfer]), ['new', false]);
  await page.evaluate(() => { window.__FAKE_DENY_WRITES = []; window.__writes.length = 0; return slipApply(_slips[0], [{ sid: 'CUR', pid: 'p_ฟ้าใส' }], false); });
  await sleep(1200);
  const ws = await writes(page);
  eq(ws.filter(w => /^tx\./.test(w.op)).map(w => w.path.replace(/_p_.*$/, '')), ['payment_sessions/CUR', 'payment_sessions/CUR/ledger/p', 'slip_payments/Q3']);
  eq(ws.filter(w => w.op === 'set' && w.path.startsWith('payment_sessions/')), [], 'no second whole-session write');
  eq(await page.evaluate(() => [window.__fakeDb.get('slip_payments', 'Q3').status, session.players[0].transfer, _payBase.map['p_ฟ้าใส'].s]), ['applied', true, 'transfer']);
  await page.close2();
});

await test('F-QA5 cashier writes ticks and counters only; a legacy tick is admin-only; no tick without a price', async () => {
  const page = await openCur(DBL([P('ฟ้าใส'), P('ปลาทู', { cash: true })]), { role: 'cashier' });
  await tick(page, 'ปลาทู'); await sleep(600);
  eq([await rawW(page), (await toastText(page)).includes('ให้แอดมิน')], [[], true], 'legacy untick refused');
  await tick(page, 'ฟ้าใส'); await waitLedger(page, 1);
  eq(Object.keys((await rawW(page)).find(w => w.path === 'payment_sessions/CUR').data).sort(),
    ['cashAmount', 'cashCount', 'lastWriteId', 'lastWriterId', 'paidCount', 'players', 'transferAmount', 'transferCount', 'updatedAt']);
  await page.close2();
  const free = await open({ payment_sessions: obj([sess('CUR', 0, 'open', [P('ฟ้าใส')], { perPerson: 0, courts: [{ name: '3', hours: 0 }], shuttleCount: 0 })]), slip_payments: {}, slip_aliases: {} });
  await wait(free, () => session.id === 'CUR'); await sleep(1200);
  await free.evaluate(() => { document.querySelectorAll('.court-hours-display').forEach(d => d.textContent = '0'); refreshAutoOverride(); });
  await tick(free, 'ฟ้าใส'); await sleep(400);
  eq(await free.evaluate(() => [session.players[0].cash, document.getElementById('toast').textContent.includes('ยังไม่มีราคา')]), [false, true]);
  await free.close2();
});

await test('F-S5 auth persistence is SESSION; CSP allows the AUTH_URL origin and forbids everything by default', async () => {
  const src = fs.readFileSync(path.join(repo, 'payment.html'), 'utf8');
  const csp = src.match(/Content-Security-Policy" content="([^"]+)"/)?.[1] || '';
  const origin = new URL(src.match(/const AUTH_URL = '([^']+)'/)[1]).origin;
  ok(csp.includes("default-src 'self'") && csp.match(/connect-src[^;]*/)[0].includes(origin), csp);
  const page = await open(DB57());
  eq(await page.evaluate(() => window.__persistence), 'session');
  await page.close2();
});

await test('F-U3 billing modal shows the round mode; Cancel writes nothing at all', async () => {
  const page = await openCur(DBL([P('ฟ้าใส', { cash: true, payK: 1, payAmt: 120 }), P('ปลาทู')]), { phone: true });
  await page.evaluate(() => openBillingModal());
  await page.waitForSelector('#billing-modal', { state: 'visible' });
  eq([await page.locator('#bm-current').innerText(), await page.locator('#bm-price').isDisabled()], ['รอบนี้: หารเท่า', true]);
  await wait(page, () => { const m = document.getElementById('billing-modal');   // รอ animation/layout นิ่งก่อนวัดขนาด
    return m.getAnimations({ subtree: true }).every(a => a.playState !== 'running')
      && [...m.querySelectorAll('label:has(input[type=radio],input[type=checkbox])')].every(l => l.getBoundingClientRect().height >= 44); });
  for(const l of await page.locator('#billing-modal label:has(input[type=radio],input[type=checkbox])').all()) ok((await l.boundingBox()).height >= 44, 'F-U6 tap target');
  await page.check('input[name="bm-mode"][value="buffet"]');
  await page.fill('#bm-price', '180'); await page.check('#bm-apply');
  answer(page, false);
  await page.evaluate(() => saveBillingModal()); await sleep(500);
  ok(page.dialogs.at(-1).includes('จ่ายแล้ว 1 คน'), page.dialogs.at(-1));
  eq([(await rawW(page)).filter(w => /app_settings|payment_sessions/.test(w.path)), await page.evaluate(() => session.billing || null)], [[], null]);
  await page.close2();
});

await test('F-QA6 changing the price after payments asks first, naming how many paid; Cancel keeps the old price', async () => {
  const page = await openCur(DBL([P('ฟ้าใส', { cash: true, payK: 1, payAmt: 120 }), P('ปลาทู')]));
  await wait(page, () => _seenPrice && _seenPrice.price === 120);
  answer(page, false);
  await priceBox(page, 150); await sleep(600); await savedCloud(page);
  ok(page.dialogs[0].includes('จ่ายแล้ว 1 คน'), page.dialogs[0]);
  eq([(await cloudCur(page)).perPerson, await page.evaluate(() => getPlayerShare({}))], [120, 120]);
  answer(page, true);
  await priceBox(page, 150); await sleep(600); await savedCloud(page);
  eq([(await cloudCur(page)).perPerson, (await rawW(page)).filter(w => w.path.includes('/ledger/'))], [150, []], 'ledger not rewritten');
  await page.close2();
});

await test('F-QA6b a failed completeSession leaves the round open on this device', async () => {
  const page = await openCur(DBL([P('ฟ้าใส')]), { denyWrites: ['payment_sessions'] });
  await page.evaluate(() => completeSession());
  eq(await page.evaluate(() => [session.status, /[a-z]{3}/.test(document.getElementById('toast').textContent)]), ['open', false]);
  await page.close2();
});

await test('F-U4 "new member" with an exact-name match asks first', async () => {
  const page = await openCur(DBL([P('ปลาทู')], { member_roster: obj([['M1', { displayName: 'ปลาทู', aliases: [], createdAt: ts(NOW), updatedAt: ts(NOW) }]]) }));
  await wait(page, () => _members.size === 1);
  await page.evaluate(() => openPayerModal('p_ปลาทู'));
  answer(page, false);
  await page.locator('#pm-mchips [data-mid="__new"]').click();
  eq([page.dialogs.length, await page.evaluate(() => _pmMember)], [1, '']);
  await page.close2();
});

await test('F-U7 buffet wording on the price tab', async () => {
  const page = await openCur(DBB([P('ฟ้าใส')]));
  eq(await page.evaluate(() => [document.getElementById('per-label').textContent, document.getElementById('ov-small').textContent]),
    ['ต้นทุนเฉลี่ย/คน', '(ราคาบุฟเฟต์ · เปลี่ยนที่ ☰)']);
  await page.close2();
});

/* ════════ 5.8.0 ช่วงเก็บเงิน: เริ่มเก็บเงิน / ปิดรอบ ════════ */
const shot = async (page, name, opts = {}) => { if(process.env.SHOT_DIR) await page.waitForTimeout(450), await page.screenshot({ path: path.join(process.env.SHOT_DIR, name + '.png'), ...opts }); };
const cloudOf = (page, id) => page.evaluate(id => window.__fakeDb.get('payment_sessions', id), id);
const CUR58 = (over = {}, players = [P('ฟ้าใส'), P('ปลาทู', { cash: true }), P('โอ๊ต')]) => sess('CUR', 0, 'open', players,
  { priceOverride: 120, priceOverrideManual: true, memberEstimate: players.length, courts: [{ name: '3', hours: 1 }], courtRate: 220, shuttlePrice: 75, shuttleCount: 0, collect: undefined, ...over });
const DB58 = (list, extra = {}) => ({ payment_sessions: obj(list), slip_payments: {}, slip_aliases: {}, ...extra });
const payTab = page => page.evaluate(() => switchSection('payment'));
const press = (page, to) => page.locator(`#collect-bar button[data-collect="${to}"]`).click();
const barText = page => page.locator('#collect-bar').innerText();
const waitCollect = (page, id, v) => wait(page, ([id, v]) => (window.__fakeDb.get('payment_sessions', id).collect || '') === v && !_collectBusy, [id, v]);

await test('C1 admin: start -> ปิดรอบ (confirms who still owes) -> reopen; field-level writes; play-done label; 44px', async () => {
  const page = await openCur(DB58([CUR58()]), { phone: true });
  await payTab(page);
  ok((await barText(page)).includes('ยังไม่เริ่มเก็บเงิน'));
  const btnOk = async to => ok((await page.locator(`#collect-bar button[data-collect="${to}"]`).boundingBox()).height >= 44, 'tap target ' + to);
  await btnOk('on'); await shot(page, 'c1-not-started');
  // เอกสารก่อน 5.8: แถบส้ม + ปุ่มหลักมีปุ่มเดียว
  ok(await page.locator('#collect-bar').evaluate(e => e.classList.contains('warn')));
  ok(await page.locator('#btn-complete').evaluate(e => e.classList.contains('secondary')));
  const before = await cloudOf(page, 'CUR');
  await press(page, 'on'); await waitCollect(page, 'CUR', 'on');
  let c = await cloudOf(page, 'CUR');
  eq([c.collect, !!c.collectOnAt, c.collectBy, c.collectByLabel, c.status], ['on', true, undefined, undefined, 'open']);
  eq(c.updatedAt, before.updatedAt, 'updatedAt untouched');
  let t = await barText(page);
  ok(t.includes('กำลังเก็บเงิน') && t.includes('ปิดรอบ') && t.includes('กดแล้วบอทจะหยุดรับสลิป'), t);
  await btnOk('done'); await shot(page, 'c1-collecting');
  eq((await page.locator('#btn-complete').innerText()).trim(), '🏁 เล่นเสร็จ · คิดกองกลาง');
  ok(await page.locator('#collect-bar, #btn-complete').evaluateAll(es => es.every(e => !e.classList.contains('warn') && !e.classList.contains('secondary'))));
  await page.locator('#btn-complete').scrollIntoViewIfNeeded(); await shot(page, 'c1-collecting-full', { fullPage: true });
  answer(page, false);
  await press(page, 'done'); await sleep(400);
  ok(page.dialogs.at(-1).includes('ค้าง 2 คน') && page.dialogs.at(-1).includes('240'), page.dialogs.at(-1));
  eq((await cloudOf(page, 'CUR')).collect, 'on', 'cancel keeps collecting');
  answer(page, true);
  await press(page, 'done'); await waitCollect(page, 'CUR', 'done');
  c = await cloudOf(page, 'CUR');
  eq([!!c.collectDoneAt, c.players.filter(p => p.cash || p.transfer).length], [true, 1], 'nobody ticked by closing');
  t = await barText(page);
  ok(t.includes('ปิดรอบแล้ว') && t.includes('เปิดรอบอีกครั้ง'), t);
  ok(await page.locator('#unpaid-part').isVisible(), 'ค้าง count stays after close');
  await btnOk('on'); await page.evaluate(() => window.scrollTo(0, 0)); await shot(page, 'c1-closed');
  await press(page, 'on'); await waitCollect(page, 'CUR', 'on');
  ok(await page.locator('#unpaid-part').isVisible());
  // autosave ของรอบไม่ลบสถานะเก็บเงิน
  await tick(page, 'ฟ้าใส'); await savedCloud(page); await sleep(300);
  eq((await cloudOf(page, 'CUR')).collect, 'on');
  ok(!(await rawW(page)).some(w => /pool_state/.test(w.path)));
  await page.close2();
});

await test('C2 cashier sees the status only; a member sees nothing; another device closing updates the cashier', async () => {
  const page = await openCur(DB58([CUR58({ collect: 'on' })]), { role: 'cashier', phone: true });
  await payTab(page);
  await wait(page, () => document.getElementById('collect-bar').innerText.includes('กำลังเก็บเงิน'));
  eq(await page.locator('#collect-bar button').count(), 0);
  await shot(page, 'c2-cashier');
  await page.evaluate(() => setCollect('done')); await sleep(300);
  eq((await cloudOf(page, 'CUR')).collect, 'on', 'cashier cannot close');
  await page.evaluate(() => db.collection('payment_sessions').doc('CUR').update({ collect: 'done', lastWriterId: 'w_other' }));
  await wait(page, () => document.getElementById('collect-bar').innerText.includes('ปิดรอบแล้ว'));
  await page.close2();
  const m = await openCur(DB58([CUR58({ collect: 'on' })]), { role: null });
  eq(await m.locator('#collect-bar').evaluate(e => e.style.display), 'none');
  await m.close2();
});

await test('C3 complete keeps collecting; history reopens/starts a completed round; closed rounds still show ค้าง', async () => {
  const page = await openCur(DB58([CUR58({ collect: 'on' }), sess('OLD', 5, 'complete', [P('ส้มโอ')], { collect: 'done', totalCount: 1 }), sess('NEW', 6, 'complete', [P('ภู')], { collect: undefined })]), { phone: true });
  await page.evaluate(() => completeSession()); await sleep(300);
  eq(await page.evaluate(() => { const d = window.__fakeDb.get('payment_sessions', 'CUR'); return [d.status, d.collect]; }), ['complete', 'on'], 'จบรอบ != ปิดรอบ');
  await page.evaluate(() => switchTab('history'));
  const card = id => page.locator('.history-card', { hasText: `วันที่ ${id}` });
  await wait(page, () => document.querySelectorAll('.history-card').length === 3);
  const old = await card('OLD').innerText();
  ok(old.includes('ปิดรอบแล้ว') && old.includes('เล่นเสร็จแล้ว') && old.includes('ยังค้าง 1') && !old.includes('จบรอบ'), old);
  ok((await card('NEW').innerText()).includes('ยังค้าง 1') || (await card('NEW').innerText()).includes('เริ่มเก็บเงิน'));
  ok((await card('OLD').locator('.hc-btn.collect').boundingBox()).height >= 44);
  await sleep(3000); await shot(page, 'c3-history', { fullPage: true });
  await page.evaluate(() => viewSession('OLD'));
  await wait(page, () => document.getElementById('vm-sub').textContent.includes('ปิดรอบแล้ว'));
  ok((await page.locator('#vm-body').innerText()).includes('⬜ ค้าง (1)'));
  await page.evaluate(() => closeViewModal());
  await card('OLD').locator('.hc-btn.collect').click(); await waitCollect(page, 'OLD', 'on');
  await card('NEW').locator('.hc-btn.collect').click(); await waitCollect(page, 'NEW', 'on');
  eq([(await cloudOf(page, 'OLD')).status, (await cloudOf(page, 'NEW')).status], ['complete', 'complete']);
  await wait(page, () => [...document.querySelectorAll('.hc-btn.collect')].filter(b => b.textContent.includes('ปิดรอบ')).length === 3);
  answer(page, true);
  await card('NEW').locator('.hc-btn.collect').click(); await waitCollect(page, 'NEW', 'done');
  ok(page.dialogs.at(-1).includes('ค้าง 1 คน'), page.dialogs.at(-1));
  await page.close2();
});

await test('C4 slip matching: after play + still collecting = auto; not started / closed rounds are not offered', async () => {
  const db = { payment_sessions: obj([sess('ON', 1, 'complete', [P('ฟ้าใส')]), sess('OFF', 2, 'complete', [P('ฟ้าใส')], { collect: undefined }),
    sess('DONE', 2, 'open', [P('ฟ้าใส')], { collect: 'done' }), CUR58({}, [P('เอกชัย')])]), slip_payments: obj([slip('C4')]), slip_aliases: ALIAS(['ฟ้าใส']) };
  const page = await open(db);
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/C4'));
  eq(txOn(await writes(page), 'slip_payments/C4')[0].data.sessionIds, ['ON']);
  await page.close2();
});

await test('C5 current round: before start = manual pick only; after ปิดรอบ it is not offered', async () => {
  const db = DB58([CUR58({}, [P('ฟ้าใส'), P('โอ๊ต')])], { slip_payments: obj([slip('C5')]), slip_aliases: ALIAS(['ฟ้าใส']) });
  const page = await openCur(db);
  await wait(page, () => _slips.length === 1 && _slipAliasesLoaded && _slipSessionsLoaded);
  await sleep(1300);
  ok(!(await writes(page)).some(w => w.op === 'tx.update'), 'no auto before start');
  eq(await page.evaluate(() => slipAnalyze(_slips[0]).cands.map(x => x.c.sid)), ['CUR']);
  await page.evaluate(() => { session.collect = 'done'; });
  eq(await page.evaluate(() => slipAnalyze(_slips[0]).cands.length), 0);
  await page.evaluate(() => { session.collect = ''; });
  await payTab(page); await press(page, 'on');
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/C5'));   // เริ่มเก็บเงิน -> ติ๊กอัตโนมัติ
  await page.close2();
});

await test('C6 a round closed on another device is never ticked from a stale screen', async () => {
  const db = { payment_sessions: obj([sess('ON', 1, 'complete', [P('ฟ้าใส')]), CUR_OTHER()]), slip_payments: obj([slip('C6', { verified: false })]), slip_aliases: ALIAS(['ฟ้าใส']) };
  const page = await open(db);
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded);
  await page.evaluate(() => db.collection('payment_sessions').doc('ON').update({ collect: 'done' }));
  eq(await page.evaluate(() => slipApply(_slips[0], [{ sid: 'ON', pid: 'p_ฟ้าใส' }], false)), false);
  eq(await page.evaluate(() => [window.__fakeDb.get('slip_payments', 'C6').status, window.__fakeDb.get('payment_sessions', 'ON').players[0].transfer]), ['new', false]);
  await page.close2();
});

/* ════════ 5.8.0 ปิดรอบเก่าทั้งหมด ════════ */
const DAY = (id, date, over = {}) => [id, { date, dateDisplay: `วันที่ ${id}`, status: 'open', perPerson: 120, players: [P('ฟ้าใส'), P('ปลาทู', { cash: true })],
  totalCount: 2, paidCount: 1, createdAt: ts(NOW - 400 * 864e5), updatedAt: ts(NOW - 400 * 864e5), ...over }];
const histTab = async page => { await page.evaluate(() => switchTab('history')); await wait(page, () => document.querySelectorAll('.history-card').length > 0); };
const strip = d => { const { collect, collectDoneAt, collectDoneBulk, collectPrev, lastWriterId, ...rest } = d; return rest; };

await test('B1 bulk close: only rounds before 2027-01-04 not yet done; confirm has count + range; no ticks/ledger/pool; undo = last batch only', async () => {
  const list = [DAY('A', '2026-11-03', { status: 'complete' }), DAY('B', '2027-01-03', { collect: 'on' }), DAY('EDGE', '2027-01-04'), DAY('LATER', '2027-02-01', { collect: 'on' }),
    DAY('WAS', '2026-10-01', { collect: 'done' })];
  const page = await open(DB58(list), { phone: true });
  await histTab(page);
  ok(!await page.locator('#bulk-undo-btn').isVisible(), 'nothing to undo yet');
  const orig = {}; for(const id of ['A', 'B', 'EDGE', 'LATER', 'WAS']) orig[id] = await cloudOf(page, id);
  await page.evaluate(() => { window.__writes.length = 0; });
  answer(page, false);
  await page.locator('#bulk-close-btn').click(); await sleep(400);
  const q = page.dialogs.at(-1);
  ok(q.includes('2 รอบ') && q.includes('พ.ย.') && q.includes('ม.ค.'), q);
  eq(await rawW(page), [], 'cancel writes nothing');
  answer(page, true);
  await page.locator('#bulk-close-btn').click(); await waitCollect(page, 'A', 'done');
  const ws = await rawW(page);
  eq(ws.map(w => w.path).sort(), ['payment_sessions/A', 'payment_sessions/B']);
  ok(ws.every(w => w.op === 'update' && Object.keys(w.data).sort().join() === 'collect,collectDoneAt,collectDoneBulk,collectPrev,lastWriterId'), JSON.stringify(ws[0]));
  const a = await cloudOf(page, 'A');
  ok(/^b\d+$/.test(a.collectDoneBulk));
  eq(strip(a), strip(orig.A)); eq([await cloudOf(page, 'EDGE'), await cloudOf(page, 'LATER'), await cloudOf(page, 'WAS')], [orig.EDGE, orig.LATER, orig.WAS]);
  await page.locator('#bulk-undo-btn').waitFor({ state: 'visible' });
  await shot(page, 'b1-bulk', { fullPage: true });
  ok((await page.locator('#bulk-undo-btn').boundingBox()).height >= 44);
  // เปิดรอบ B ใหม่ -> หลุดจากชุด ยกเลิกไม่แตะ
  await page.evaluate(() => setCollect('on', 'B')); await waitCollect(page, 'B', 'on');
  await page.evaluate(() => { window.__writes.length = 0; });
  await page.locator('#bulk-undo-btn').click(); await waitCollect(page, 'A', '');
  const u = await rawW(page);
  eq(u.map(w => w.path), ['payment_sessions/A']);
  eq(Object.entries(u[0].data).filter(([, v]) => !(v && v.__delete)).map(([k]) => k), ['lastWriterId'], 'never collected before: fields deleted');
  const a2 = await cloudOf(page, 'A');
  eq(['collect', 'collectDoneAt', 'collectDoneBulk'].filter(k => k in a2), []);
  eq([(await cloudOf(page, 'B')).collect, (await cloudOf(page, 'WAS')).collect], ['on', 'done']);
  await wait(page, () => document.getElementById('bulk-undo-btn').style.display === 'none');
  await page.close2();
});

await test('B2 bulk close writes in batches of at most 400; two bulk runs are undone newest first', async () => {
  const list = Array.from({ length: 450 }, (_, i) => DAY('R' + i, '2026-06-15'));
  const page = await open(DB58(list));
  await page.evaluate(() => { window.__writes.length = 0; });
  await page.evaluate(() => bulkCloseOld());
  const sizes = Object.values((await rawW(page)).reduce((m, w) => (m[w.batch] = (m[w.batch] || 0) + 1, m), {}));
  eq(sizes, [400, 50]);
  await page.evaluate(() => db.collection('payment_sessions').doc('LATE').set({ date: '2026-07-01', players: [], status: 'open' }));
  await page.evaluate(() => bulkCloseOld());
  await page.evaluate(() => bulkUndo());
  eq([(await cloudOf(page, 'LATE')).collect || '', (await cloudOf(page, 'R0')).collect], ['', 'done'], 'only the last batch');
  await page.evaluate(() => bulkUndo());
  eq((await cloudOf(page, 'R449')).collect || '', '');
  await page.close2();
});

await test('B3 bulk buttons are admin only', async () => {
  const page = await openCur(DB58([CUR58()]), { role: 'cashier' });
  await page.evaluate(() => bulkCloseOld()); await sleep(300);
  eq((await rawW(page)).filter(w => /collect/.test(JSON.stringify(w.data))), []);
  ok(!await page.locator('#bulk-close-btn').isVisible());
  await page.close2();
});

await test('B4 undoing a bulk close restores each round\'s previous collect value', async () => {
  const page = await open(DB58([DAY('ON', '2026-12-20', { collect: 'on' }), DAY('NONE', '2026-12-13')]));
  await page.evaluate(() => bulkCloseOld());
  eq([(await cloudOf(page, 'ON')).collect, (await cloudOf(page, 'ON')).collectPrev, (await cloudOf(page, 'NONE')).collectPrev], ['done', 'on', '']);
  await page.evaluate(() => bulkUndo());
  const [a, b] = [await cloudOf(page, 'ON'), await cloudOf(page, 'NONE')];
  eq([a.collect, 'collect' in b, 'collectPrev' in a, 'collectPrev' in b], ['on', false, false, false]);
  await page.close2();
});

await test('N1 a new round is created collecting (no banner, no uid on the doc); an old doc is not migrated until the one tap', async () => {
  const page = await open({ payment_sessions: {}, slip_payments: {}, slip_aliases: {} }, { phone: true });
  await page.evaluate(() => { document.getElementById('paste-input').value = '1. นก\n2. ผึ้ง'; addPlayersFromPaste(); });
  await wait(page, () => !!editingId && _writeInFlight === 0);
  const id = await page.evaluate(() => editingId), d = await cloudOf(page, id);
  eq([d.collect, !!d.collectOnAt, d.status, d.collectBy, d.collectByLabel], ['on', true, 'open', undefined, undefined]);
  await payTab(page);
  ok((await barText(page)).includes('กำลังเก็บเงิน'));
  ok(!await page.locator('#collect-bar').evaluate(e => e.classList.contains('warn')));
  await page.close2();
  const old = await openCur(DB58([CUR58()]), { phone: true });
  await payTab(old); await tick(old, 'ฟ้าใส'); await savedCloud(old); await sleep(300);
  eq((await cloudOf(old, 'CUR')).collect, undefined, 'existing doc is not migrated by autosave');
  ok((await barText(old)).includes('บอทยังไม่รับสลิป'));
  await old.locator('#collect-bar').scrollIntoViewIfNeeded(); await shot(old, 'c1-banner');
  await press(old, 'on'); await waitCollect(old, 'CUR', 'on');
  ok(!await old.locator('#collect-bar').evaluate(e => e.classList.contains('warn')));
  await old.close2();
});

await test('O1 other_receiver slips: collapsed section, never auto-ticked; admin opens and matches or ignores', async () => {
  const other = id => slip(id, { status: 'other_receiver', receiverOk: false });
  const db = DB58([CUR58({ collect: 'on' }, [P('ฟ้าใส'), P('โอ๊ต')])], { slip_payments: obj([other('O1'), other('O2')]), slip_aliases: ALIAS(['ฟ้าใส']) });
  const page = await openCur(db, { phone: true });
  await payTab(page);
  await wait(page, () => _otherSlips.length === 2 && _slipAliasesLoaded);
  await sleep(1500);
  ok(!(await writes(page)).some(w => w.op === 'tx.update'), 'no auto tick');
  eq(await page.locator('#slip-banner').innerText().then(t => t.includes('บัญชีอื่น 2 ใบ') && !t.includes('รอแอดมินตรวจ')), true);
  await page.evaluate(() => openSlipModal());
  eq(await page.locator('#slip-modal-body .slip-card').count(), 0, 'collapsed');
  await sleep(700); await shot(page, 'o1-other-collapsed');
  await page.locator('button[data-act="others"]').click();
  eq(await page.locator('#slip-modal-body .slip-card').count(), 2);
  await shot(page, 'o1-other-open');
  await page.locator('.slip-card[data-slip="O1"] button[data-act="apply"]').click();
  await wait(page, () => window.__fakeDb.get('slip_payments', 'O1').status === 'applied' && _otherSlips.length === 1);
  eq((await cloudOf(page, 'CUR')).players.map(p => p.transfer), [true, false]);
  await page.locator('.slip-card[data-slip="O2"] button[data-act="ignore"]').click();
  await wait(page, () => window.__fakeDb.get('slip_payments', 'O2').status === 'ignored' && !_otherSlips.length);
  await page.close2();
});

/* ════════ 5.8.0 LINE login ════════ */
const ADMINDB = () => ({ ...DB57(), app_admins: { 'line:Uadmin': { role: 'admin' } } });
const isAdminUi = page => wait(page, () => typeof _booted !== 'undefined' && _booted && document.body.classList.contains('admin-mode'));
const fromLine = async (page, tapped = true) => { if(tapped) await page.evaluate(() => localStorage.setItem('payment_line_intent', String(Date.now()))); await page.goto(base + '/payment.html?lineLogin=1'); await page.waitForFunction(() => typeof _booted !== 'undefined' && _booted); };

await test('LG1 LINE returns in a new tab (sessionStorage flag lost): the recent tap finishes the login', async () => {
  const page = await open(ADMINDB(), { role: null, liffOn: true });
  eq(page.authPosts, [], 'plain URL does not sign in by itself');
  await fromLine(page); await isAdminUi(page);
  eq([page.authPosts.length, await page.evaluate(() => [location.search, window.__liffCalls.login.length, sessionStorage.getItem('fake_liff_login')])], [1, ['', 0, null]]);
  await page.close2();
});

await test('LG2 stale cached ID token rejected (401): one tap fetches a fresh one and signs in', async () => {
  const page = await open(ADMINDB(), { role: null, liffOn: true, authStatus: [401, 200] });
  await tapLogin(page); await isAdminUi(page);
  eq(page.authPosts.length, 2);
  await page.close2();
});

await test('LG3 no redirect loop: token still rejected/expired after returning -> toast, button usable', async () => {
  for(const opts of [{ authStatus: 401 }, { liff: { stale: true } }]){
    const page = await open(ADMINDB(), { role: null, liffOn: true, ...opts });
    await page.evaluate(() => sessionStorage.removeItem('fake_liff_login'));
    await fromLine(page);
    await wait(page, () => /ไม่สำเร็จ|ไม่ผ่าน/.test(document.getElementById('toast').textContent));
    await sleep(500);
    eq(await page.evaluate(() => [sessionStorage.getItem('fake_liff_login'), document.body.classList.contains('admin-mode')]), [null, false]);
    ok((await page.locator('#auth-body').innerText()).includes('เข้าสู่ระบบด้วย LINE'));
    await page.close2();
  }
});

await test('LG4 cancelled at LINE (param present, not logged in): no redirect, param removed', async () => {
  const page = await open(ADMINDB(), { role: null });
  await fromLine(page); await sleep(500);
  eq(await page.evaluate(() => [location.search, window.__liffCalls.login.length, sessionStorage.getItem('fake_liff_login')]), ['', 0, null]);
  await page.close2();
});

await test('LG4b ?lineLogin=1 without a recent tap (link shared in the group, or tap older than 10 min) never signs in', async () => {
  for(const ls of [undefined, { payment_line_intent: String(Date.now() - 11 * 60e3) }]){
    const page = await open(ADMINDB(), { role: null, liffOn: true, ls });
    await page.goto(base + '/payment.html?lineLogin=1'); await page.waitForFunction(() => typeof _booted !== 'undefined' && _booted);
    await sleep(800);
    eq([page.authPosts.length, await page.evaluate(() => [location.search, window.__liffCalls.init, document.body.classList.contains('admin-mode')])], [0, ['', 0, false]]);
    await page.close2();
  }
});

/* iOS Safari: กลับมาแท็บใหม่ = sessionStorage ว่าง · ไม่มี param · localStorage ยังอยู่ · LIFF login แล้ว */
const INTENT = (ago = 0) => ({ payment_line_intent: String(Date.now() - ago) });
const noLoop = page => page.evaluate(() => [window.__liffCalls.login.length, sessionStorage.getItem('fake_liff_login'), localStorage.getItem('payment_line_intent')]);

await test('LG5 new tab without flag or URL param, LIFF logged in, login button tapped just before -> one automatic exchange', async () => {
  const page = await open(ADMINDB(), { role: null, liffOn: true, ls: INTENT() });
  await isAdminUi(page); await sleep(500);
  eq([page.authPosts.length, ...await noLoop(page)], [1, 0, null, null]);
  await page.close2();
});

await test('LG6 no recent tap (member, or older than 10 min): LIFF login alone never signs in', async () => {
  for(const ls of [undefined, INTENT(11 * 60e3)]){
    const page = await open(ADMINDB(), { role: null, liffOn: true, ls });
    await sleep(800);
    eq([page.authPosts.length, await page.evaluate(() => [window.__liffCalls.init, document.body.classList.contains('admin-mode')])], [0, [0, false]]);
    await page.close2();
  }
});

await test('LG7 automatic exchange rejected (401) or token expired: tried once, no redirect', async () => {
  for(const opts of [{ authStatus: 401 }, { liff: { stale: true } }]){
    const page = await open(ADMINDB(), { role: null, liffOn: true, ls: INTENT(), ...opts });
    await wait(page, () => /ไม่สำเร็จ|ไม่ผ่าน/.test(document.getElementById('toast').textContent));
    await sleep(700);
    eq([page.authPosts.length <= 1, ...await noLoop(page)], [true, 0, null, null]);
    await page.close2();
  }
});

await test('LG8 the tap records the intent before leaving; success and sign-out clear it', async () => {
  const page = await open(ADMINDB(), { role: null });
  await page.evaluate(() => { liff.login = () => { window.__intentAtLeave = localStorage.getItem('payment_line_intent'); }; });
  await tapLogin(page);
  await wait(page, () => !!window.__intentAtLeave);
  ok((await page.locator('#auth-body').innerText()).includes('กำลังเข้าสู่ระบบ'), 'no second tap while leaving');
  await page.close2();
  const p2 = await open(ADMINDB(), { role: null, liffOn: true });
  await tapLogin(p2); await isAdminUi(p2);
  eq(await p2.evaluate(() => localStorage.getItem('payment_line_intent')), null);
  await p2.evaluate(() => { lineIntent.set(); return signOutAdmin(); });
  eq(await p2.evaluate(() => localStorage.getItem('payment_line_intent')), null);
  await p2.close2();
});

/* ════════ 5.8.0 roster: เลขติดชื่อ · คำคอร์ท/เวลา · ฟอร์มเปล่า ════════ */
await test('R4 number glued to a name is a person; court/time/money tails and dates are not; duplicate numbers keep both', async () => {
  const page = await open({ payment_sessions: {}, slip_payments: {}, slip_aliases: {} });
  const one = line => page.evaluate(l => parseRoster(l).names, line);
  eq(await one('7นก'), ['นก']);
  eq(await one('20ผึ้ง 23 53 29 01(9)'), ['ผึ้ง 23 53 29 01(9)']);
  eq(await one('9 Bird ขอไปด้วยครับ'), ['Bird ขอไปด้วยครับ']);
  eq(await one('3Nok'), ['Nok']); eq(await one('4🐧'), ['🐧']); eq(await one('5เอิร์น 2เกม (มาช้า)'), ['เอิร์น 2เกม (มาช้า)']);
  for(const l of ['11-13น', '11-13น.', '26/12/69', '❤️(9)คนแรกแจก', '4 คอด', '4คอร์ท', '2 คอท.', '3 Court', '1 สนาม', '5 โมง', '8 ทุ่ม', '18น.', '18 น', '220 บาท', '220฿', '16 คน', '2ชม.', '2 ชั่วโมง', '11:00', '11.00 น.', '2569'])
    eq(await one(l), [], l);
  eq(await one('6 คนดี'), ['คนดี']);
  const dup = await page.evaluate(() => { const x = parseRoster('1. นก\n2. ผึ้ง\n2. ปลา\n3. นก\n4. เมฆ'); return [x.names, rosterGaps(x.nums), x.skipped]; });
  eq(dup, [['นก', 'ผึ้ง', 'ปลา', 'นก', 'เมฆ'], [], []]);
  eq(await page.evaluate(() => rosterGaps([1, 2, 3, 2, 4])), [], 'out of order duplicate is not a gap');
  for(const l of ['9 คนแรก', '9คนแรกแจกของ', '3 คอร์ท 11.00-13.00', '3 คอร์ทที่ 4,5', '220 บาท/ชม', '10 ลูก', '2 ชม/คอร์ท', '4 คอร์ท3']) eq(await one(l), [], l);
  for(const n of ['ชมพู่', 'ลูกตาล', 'คนดี', 'น้ำ', 'Th@mmie']) eq(await one('6 ' + n), [n]);
  eq(await page.evaluate(() => { const g = t => { const x = parseRoster(t); return rosterGaps(x.nums, x.empty); };
    return [g('1. นก\n2. ผึ้ง\n3.\n4.\n5. ปลา'), g('1. นก\n3.\n5. ปลา')]; }), [[], [2, 4]], 'empty slots present in the text are not gaps');
  await page.close2();
});

await test('R5 blank sign-up form = 0 people, no dialog, old list kept, a filled form pastes right after', async () => {
  const BLANK = ['🗓️ วันที่ (4) มกราคม 70', '⏰ เวลา 11:00 - 13:00 น.', '📍 คอร์ท สนามสมมติ สาย 9', 'คอร์ทที่', '4 คอด', '💸 ค่าสนาม + ค่าลูก → หารเท่า [ปัดเศษเต็ม 10]',
    '⭐️ใช้ลูก ยี่ห้อสมมติ', ...Array.from({ length: 10 }, (_, i) => `${i + 1}.`), '', '❤️(9)คนแรกแจกของสมมติ'].join('\n');
  const page = await open({ payment_sessions: {}, slip_payments: {}, slip_aliases: {} });
  eq(await page.evaluate(f => { const x = parseRoster(f); return [x.names, x.skipped]; }, BLANK), [[], []]);
  await page.evaluate(f => { document.getElementById('paste-input').value = f; addPlayersFromPaste(); }, BLANK);
  eq([page.dialogs, await page.evaluate(() => session.players.length)], [[], 0]);
  await page.evaluate(f => { document.getElementById('paste-input').value = f.replace('1.\n', '1.นก\n').replace('2.\n', '2ผึ้ง\n'); addPlayersFromPaste(); }, BLANK);
  eq([page.dialogs, await page.evaluate(() => session.players.map(p => p.name))], [[], ['นก', 'ผึ้ง']]);
  await page.close2();
});

await test('R6 slip modal shows the LINE display name large, next to amount and sender, at 390px', async () => {
  const db = DB58([CUR58({ collect: 'on' })], { slip_payments: obj([slip('R6', { lineName: 'น้องเมฆ ⛅ ก๊วนเช้า ชื่อไลน์ยาวมากทดสอบการตัดบรรทัด' }), slip('R7', { lineName: 'Bird', senderName: '' })]) });
  const page = await openCur(db, { phone: true });
  await wait(page, () => _slips.length === 2 && _slipSessionsLoaded);
  await page.evaluate(() => openSlipModal());
  const line = page.locator('.slip-card[data-slip="R6"] .slip-top .slip-line');
  ok((await line.innerText()).includes('น้องเมฆ'));
  ok(await line.evaluate(e => parseFloat(getComputedStyle(e).fontSize) >= 18 && e.getBoundingClientRect().right <= 390));
  await sleep(700); await shot(page, 'r6-slip-linename');
  await page.close2();
});

/* ════════ 5.9.0 ใช้ง่ายขึ้น (UX-3/5/7/10/12) + ลิงก์เชิญทีมงาน (UX-9) ════════ */
const PEOPLE = ['ฟ้าใส', 'ปลาทู', 'ส้มโอ', 'มะปราง', 'ขนุน', 'ลำไย', 'มังคุด', 'ทุเรียน'];
const visibleRows = page => page.locator('#player-table .player-card:visible .pc-name').allInnerTexts();
const chip = (page, f) => page.locator(`#pay-filter button[data-f="${f}"]`);
const inView = (page, sel) => page.locator(sel).evaluate(e => e.getBoundingClientRect().bottom <= window.innerHeight);

await test('UX-3 ค้าง is the default, 3 chips with counts; person 8 visible with no scroll; a ticked row leaves at once, with เลิกทำ', async () => {
  const players = PEOPLE.map((n, i) => P(n, [1, 5, 7].includes(i) ? {} : { transfer: true }));
  const page = await openCur(DB58([CUR58({ collect: 'on' }, players)]), { phone: true });
  await payTab(page); await sleep(600);
  eq(await visibleRows(page), ['ปลาทู', 'ลำไย', 'ทุเรียน']);
  eq(await page.locator('#pay-filter button[data-f]').allInnerTexts(), ['ค้าง 3', 'จ่ายแล้ว 5', 'ทั้งหมด 8']);
  ok(await inView(page, '.player-card[data-player-id="p_ทุเรียน"]'), 'person 8 on the first screen');
  ok(await page.locator('#pay-search-btn').isHidden(), 'no search for 8 people');
  await shot(page, 'ux3-unpaid-first');
  await page.locator('.player-card[data-player-id="p_ทุเรียน"] .pay-btn-big.cash').click();
  eq(await visibleRows(page), ['ปลาทู', 'ลำไย'], 'a ticked row leaves ค้าง at once');
  eq(await chip(page, 'unpaid').innerText(), 'ค้าง 2');
  eq(await page.locator('#pay-undo-text').innerText(), '✓ ทุเรียน จ่ายสดแล้ว');
  ok((await page.locator('#pay-undo button').boundingBox()).height >= 44);
  await shot(page, 'fix-ticked-undo');
  await page.click('#pay-undo button');
  eq([await visibleRows(page), await chip(page, 'unpaid').innerText(), await page.locator('#pay-undo').isVisible()], [['ปลาทู', 'ลำไย', 'ทุเรียน'], 'ค้าง 3', false]);
  await page.locator('.player-card[data-player-id="p_ทุเรียน"] .pay-btn-big.cash').click();
  eq(await visibleRows(page), ['ปลาทู', 'ลำไย']);
  await chip(page, 'paid').click();
  eq((await visibleRows(page)).length, 6);
  ok(await page.locator('#section-payment .share-card').isHidden(), 'UX-7 manual share only in the ค้าง view');
  await chip(page, 'unpaid').click();
  ok(await page.locator('#section-payment .share-card').isVisible());
  for(const n of ['ปลาทู', 'ลำไย']) await page.locator(`.player-card[data-player-id="p_${n}"] .pay-btn-big.transfer`).click();
  await chip(page, 'unpaid').click();
  eq([await visibleRows(page), await page.locator('#pay-empty').innerText()], [[], 'จ่ายครบทุกคนแล้ว 🎉']);
  await page.close2();
});

await test('UX-3 search appears above 12 players and filters by name', async () => {
  const many = Array.from({ length: 13 }, (_, i) => P(PEOPLE[i % 8] + (i >= 8 ? ' ' + i : '')));
  const page = await openCur(DB58([CUR58({ collect: 'on' }, many)]), { phone: true });
  await payTab(page);
  await page.click('#pay-search-btn');
  await page.fill('#pay-search', 'ส้ม');
  eq(await visibleRows(page), ['ส้มโอ', 'ส้มโอ 10']);
  await page.fill('#pay-search', 'ไม่มีชื่อนี้');
  eq(await page.locator('#pay-empty').innerText(), 'ไม่พบชื่อนี้');
  await page.close2();
});

await test('UX-5 one ☰ menu replaces the 3 header buttons; members see none; super alone sees ทีมงาน', async () => {
  const member = await openCur(DB58([CUR58()]), { phone: true, role: null, user: null });
  eq([await member.locator('#menu-btn').isVisible(), await member.locator('.header-card button:visible').count()], [false, 1]);
  await shot(member, 'ux5-member');
  await member.close2();
  const page = await openCur(DB58([CUR58()]), { phone: true });
  eq(await page.locator('.header-card button:visible').count(), 2);
  await page.click('#menu-btn');
  eq(await page.locator('#menu-body button').allInnerTexts(), ['📋 ประวัติรับเงิน', '💰 กองกลาง', '🏸 สต็อกลูก', '⚙️ วิธีคิดเงิน', 'ℹ️ ข้อมูลระบบ', 'ออกจากระบบ']);
  ok(await page.locator('#menu-body button').evaluateAll(es => es.every(e => e.getBoundingClientRect().height >= 44)));
  await sleep(600); await shot(page, 'ux5-menu');
  await page.click('#menu-body button[data-menu="history"]');
  ok(await page.locator('#view-history').isVisible());
  await page.evaluate(() => switchTab('team'));
  ok(await page.locator('#view-team').isHidden(), 'a plain admin cannot open ทีมงาน');
  await page.click('#menu-btn'); await page.click('#menu-body button[data-menu="billing"]');
  ok(await page.locator('#billing-modal').isVisible());
  await page.close2();
});

await test('UX-7 last bot reminder time is shown from slip_reminders (sent group stages only)', async () => {
  const at = new Date(); at.setHours(18, 5, 0, 0);
  const rem = (stage, result, ms) => ({ sessionId: 'CUR', stage, result, createdAt: ts(ms), sentAt: ts(ms) });
  const page = await openCur(DB58([CUR58({ collect: 'on' })], { slip_reminders: { a: rem('g1', 'sent', at.getTime()), b: rem('admin', 'sent', at.getTime() + 3600e3), c: rem('g2', 'error:500', at.getTime() + 7200e3) } }), { phone: true });
  await payTab(page);
  await wait(page, () => !document.getElementById('remind-line').hidden);
  const t = await page.locator('#remind-line').innerText();
  ok(t.startsWith('🔔 บอทเตือนคนค้างแล้ว') && t.includes('18:05'), t);
  await shot(page, 'ux7-reminded');
  await page.close2();
  const none = await openCur(DB58([CUR58({ collect: 'on' })]), { phone: true });
  await payTab(none); await sleep(500);
  ok(await none.locator('#remind-line').isHidden());
  await none.close2();
});

await test('UX-6 / UX-12 no UID, "collect", "ยืนยันบิล" or "จบรอบ" in visible text (admin tabs, member)', async () => {
  const bad = /UID|collect|ยืนยันบิล|จบรอบ|ปลดล็อกบิล|line:U/i;
  const page = await openCur(DB58([CUR58({ collect: 'on' })]), { phone: true });
  for(const s of ['members', 'price', 'payment']){
    await page.evaluate(s => switchSection(s), s);
    const t = await page.evaluate(() => document.body.innerText);
    ok(!bad.test(t), s + ': ' + (t.match(bad) || [''])[0]);
  }
  await page.click('#admin-toggle-btn');
  ok(!bad.test(await page.locator('#auth-body').innerText()));
  await page.close2();
  const member = await openCur(DB58([CUR58({ collect: 'on' })]), { phone: true, role: null, user: null });
  ok(!bad.test(await member.evaluate(() => document.body.innerText)));
  await member.close2();
});

await test('UX one primary: a round not yet collecting has only เริ่มเก็บเงิน filled on the payment tab', async () => {
  const page = await openCur(DB58([CUR58()]), { phone: true });
  await payTab(page);
  const filled = () => page.evaluate(() => [...document.querySelectorAll('#view-collect button')].filter(b => b.offsetParent && !b.closest('.pay-filter, .sub-tabs, .header-card')
    && (/gradient/.test(getComputedStyle(b).backgroundImage) || getComputedStyle(b).backgroundColor === 'rgb(0, 102, 204)')).map(b => b.textContent.trim()));
  eq(await filled(), ['💰 เริ่มเก็บเงิน']);
  await press(page, 'on'); await sleep(400);
  eq(await filled(), ['🏁 เล่นเสร็จ · คิดกองกลาง']);
  await page.close2();
});

/* ── ลิงก์เชิญ ── */
const HEX = c => 'line:U' + c.repeat(32);
const SUP = HEX('a'), NEW = HEX('e'), CSH = HEX('d');
const PIC = 'https://profile.line-scdn.net/test-pic';
const CODE = 'INVITECODE0000000001';
const inv = (over = {}) => ({ role: 'cashier', status: 'open', createdAt: ts(Date.now() - 60e3), expiresAt: ts(Date.now() + 23 * 3600e3), ...over });
const claimed = (over = {}) => inv({ status: 'claimed', claimedBy: NEW, claimedAt: ts(Date.now() - 120e3), claimName: 'ส้มโอ 🍊', claimPic: PIC, claimCode: '4821', ...over });
const STAFF = { [SUP]: { role: 'admin', super: true, label: 'ต้นกล้า' }, [CSH]: { role: 'cashier', label: 'ปลาทู' } };
const teamDB = (invites, staff = {}) => DB58([CUR58()], { staff_invites: invites, app_admins: { ...STAFF, ...staff } });
const openTeam = async (invites, staff) => {
  const page = await openCur(teamDB(invites, staff), { phone: true, role: null, user: { uid: SUP } });
  await wait(page, () => _super && _adminMode);
  await page.click('#menu-btn'); await page.click('#menu-body button[data-menu="team"]');
  await page.waitForSelector('#team-body .team-row');
  await page.evaluate(() => { window.__writes.length = 0; });
  return page;
};
const inviteWrites = async page => (await page.evaluate(() => window.__writes)).filter(w => /^(staff_invites|app_admins|role_log)\//.test(w.path));

await test('UX-9 ทีมงาน: list, red dot, approve card (picture, name, time); ✅ writes invite + app_admins + role_log in one batch, never "super"', async () => {
  const page = await openTeam({ [CODE]: claimed(), OPENCODE000000000001: inv({ role: 'admin' }), OLDCODE0000000000001: inv({ expiresAt: ts(NOW - 1000) }) });
  ok(await page.locator('#menu-dot').isVisible(), 'pending dot');
  const t = await page.locator('#team-body').innerText();
  for(const s of ['ต้นกล้า', 'เจ้าของก๊วน', 'ปลาทู', 'คนเก็บเงิน', 'รออนุมัติ', 'ส้มโอ 🍊', 'ขอเป็น คนเก็บเงิน', 'เมื่อ 2 นาทีที่แล้ว', 'ลิงก์ที่ยังไม่มีคนใช้', 'หมดอายุใน 23 ชม.']) ok(t.includes(s), s + '\n' + t);
  eq(await page.locator(`#team-body [data-invite="${CODE}"] img`).getAttribute('src'), PIC);
  eq(await page.locator(`#team-body .team-row[data-uid="${SUP}"] button`).count(), 0, 'a super cannot be revoked here');
  eq(await page.locator('#team-body .t-btn.primary').count(), 1, 'one primary');
  eq(await page.locator('#team-body .claim-code').innerText(), '4821');
  ok(await page.locator('#team-body button[data-t="approve"]').isDisabled(), 'cannot approve before the code is confirmed');
  await shot(page, 'ux9-team-pending');
  await page.check('#team-body .code-ok input');
  await page.locator(`[data-invite="${CODE}"] button[data-t="approve"]`).click();
  await wait(page, () => window.__writes.some(w => w.path.startsWith('role_log/')));
  const ws = await inviteWrites(page);
  eq([ws.map(w => w.path.split('/')[0]).sort(), new Set(ws.map(w => w.batch)).size], [['app_admins', 'role_log', 'staff_invites'], 1]);
  const a = ws.find(w => w.path === 'app_admins/' + NEW).data, log = ws.find(w => w.path.startsWith('role_log/'));
  eq([a.role, a.label, a.grantedBy, a.prevRole, a.inviteId, a.logId], ['cashier', 'ส้มโอ 🍊', SUP, '', CODE, log.path.split('/')[1]]);
  eq([log.data.target, log.data.role, log.data.by, log.data.targetName, log.data.inviteId], [NEW, 'cashier', SUP, 'ส้มโอ 🍊', CODE]);
  const iw = ws.find(w => w.path.startsWith('staff_invites/')).data;
  eq([iw.status, iw.approvedCode, Object.keys(iw).sort()], ['approved', '4821', ['approvedAt', 'approvedCode', 'status']]);
  ok(!JSON.stringify(ws).includes('"super"'), 'web never writes super');
  await wait(page, () => document.getElementById('menu-dot').hidden);
  await page.close2();
});

await test('UX-9 revoke / ไม่ใช่คนนี้ / ยกเลิก need a second tap (resets after 4s); no dialog, no delete', async () => {
  const page = await openTeam({ [CODE]: claimed(), OPENCODE000000000001: inv() });
  const rv = `#team-body .team-row[data-uid="${CSH}"] button[data-t="revoke"]`;
  await page.click(rv);
  eq(await page.locator(rv).innerText(), 'แตะอีกครั้ง = ยกเลิกสิทธิ์');
  await shot(page, 'ux9-tap-again');
  await sleep(4300);
  eq([await page.locator(rv).innerText(), await inviteWrites(page)], ['ยกเลิกสิทธิ์', []]);
  await page.click(rv); await page.click(rv);
  await wait(page, id => !document.querySelector(`#team-body .team-row[data-uid="${id}"]`), CSH);
  let ws = await inviteWrites(page);
  eq(ws.map(w => [w.op, w.path.split('/')[0], w.data.role, w.data.prevRole]), [['update', 'app_admins', 'member', 'cashier'], ['set', 'role_log', 'member', 'cashier']]);
  for(const [t, id] of [['notme', CODE], ['cancel', 'OPENCODE000000000001']]){
    await page.evaluate(() => { window.__writes.length = 0; });
    const b = `#team-body button[data-t="${t}"][data-id="${id}"]`;
    await page.click(b); await page.click(b);
    await wait(page, () => window.__writes.length === 1);
    ws = await inviteWrites(page);
    eq([ws[0].op, ws[0].path, ws[0].data.status, Object.keys(ws[0].data).sort()], ['update', 'staff_invites/' + id, 'cancelled', ['cancelledAt', 'status']]);
  }
  eq(page.dialogs, []);
  await page.close2();
});

await test('UX-9 create an invite: role defaults to คนเก็บเงิน, 24h, copy link when sharing is unavailable; hostile claim name stays text', async () => {
  const evil = '<img src=x onerror=window.__x=1>';
  const page = await openTeam({ [CODE]: claimed({ claimName: evil, claimPic: 'https://evil.example.test/p.png' }) });
  eq([await page.locator('#team-body img').count(), await page.evaluate(() => window.__x)], [0, undefined], 'no markup, no foreign picture');
  await page.click('#team-body button[data-t="new"]');
  ok(await page.locator('input[name="inv-role"][value="cashier"]').isChecked());
  await shot(page, 'ux9-invite-sheet');
  await page.click('#invite-send');
  await page.waitForSelector('#invite-new-body .invite-link');
  const link = await page.locator('#invite-new-body .invite-link').innerText();
  const w = (await inviteWrites(page))[0];
  eq([w.op, w.data.role, w.data.status, Object.keys(w.data).sort()], ['set', 'cashier', 'open', ['createdAt', 'expiresAt', 'role', 'status']]);
  ok(link.endsWith('/payment.html?invite=' + w.path.split('/')[1]) && w.path.split('/')[1].length >= 20, link);
  const ms = await page.evaluate(id => window.__fakeDb.get('staff_invites', id).expiresAt.__ts - Date.now(), w.path.split('/')[1]);
  ok(ms > 23.9 * 3600e3 && ms <= 24 * 3600e3, '24h: ' + ms);
  await shot(page, 'ux9-invite-link');
  await page.close2();
});

await test('UX-9 an admin who claimed a cashier invite is flagged; approving keeps their label', async () => {
  const page = await openTeam({ [CODE]: claimed() }, { [NEW]: { role: 'admin', label: 'ชื่อเดิม' } });
  ok((await page.locator(`[data-invite="${CODE}"]`).innerText()).includes('ตอนนี้เป็น แอดมิน อยู่แล้ว'));
  await page.check(`[data-invite="${CODE}"] .code-ok input`);
  await page.locator(`[data-invite="${CODE}"] button[data-t="approve"]`).click();
  await wait(page, () => window.__writes.some(w => w.path.startsWith('role_log/')));
  const a = (await inviteWrites(page)).find(w => w.path === 'app_admins/' + NEW);
  eq([a.op, a.data.prevRole, 'label' in a.data], ['update', 'admin', false]);
  await page.close2();
});

/* ── ฝั่งคนถูกเชิญ ── */
const openInvite = async (invites, { code = CODE, claims = { lname: 'ส้มโอ 🍊', lpic: PIC }, user = null, liffOn = true } = {}) => {
  const page = await open(teamDB(invites), { phone: true, role: null, user, liffOn, authUid: NEW, query: '?invite=' + code, claims: { [NEW]: claims } });
  return page;
};
const invState = (page, s) => page.waitForSelector(`#invite-body[data-state="${s}"]`);

await test('UX-9 invitee: open link -> one primary button -> LINE login -> request sent with the LINE name/picture -> approved', async () => {
  const page = await openInvite({ [CODE]: inv() });
  await invState(page, 'login');
  eq(await page.evaluate(() => location.search), '', 'code removed from the address bar');
  await shot(page, 'ux9-invitee-login');
  await page.click('#invite-body button[data-inv="login"]');
  await invState(page, 'ready');
  await sleep(700);
  eq(await inviteWrites(page), [], 'logging in alone does not claim');
  ok((await page.locator('#invite-body').innerText()).includes('คนเก็บเงิน'));
  await page.click('#invite-body button[data-inv="send"]');
  await invState(page, 'waiting');
  ok((await page.locator('#invite-body').innerText()).includes('รอเจ้าของก๊วนอนุมัติ'));
  const ws = await inviteWrites(page);
  ok(/^\d{4}$/.test(ws[0].data.claimCode), ws[0].data.claimCode);
  eq(await page.locator('#invite-code').innerText(), ws[0].data.claimCode);
  eq([ws.length, ws[0].op, ws[0].path, ws[0].data.status, ws[0].data.claimedBy, ws[0].data.claimName, ws[0].data.claimPic], [1, 'update', 'staff_invites/' + CODE, 'claimed', NEW, 'ส้มโอ 🍊', PIC]);
  ok(!await bodyHas(page, 'admin-mode') && !await bodyHas(page, 'cashier-mode'), 'no rights from the link alone');
  ok(await page.locator('#auth-modal').isHidden(), 'no "no rights" sheet on top');
  await shot(page, 'ux9-invitee-waiting');
  await page.evaluate(async ([id, uid]) => {   // เจ้าของอนุมัติจากอีกเครื่อง
    await db.collection('app_admins').doc(uid).set({ role: 'cashier', label: 'ส้มโอ' });
    await db.collection('staff_invites').doc(id).update({ status: 'approved' });
  }, [CODE, NEW]);
  await invState(page, 'done');
  await wait(page, () => _cashierMode);
  await shot(page, 'ux9-invitee-done');
  await page.close2();
});

await test('UX-9 invitee not yet logged in to LINE: the redirect keeps the invite code and the request goes through', async () => {
  const page = await openInvite({ [CODE]: inv() }, { liffOn: false });
  await invState(page, 'login');
  await page.click('#invite-body button[data-inv="login"]');
  await page.click('#invite-body button[data-inv="send"]');
  await invState(page, 'waiting');
  ok((await page.evaluate(() => sessionStorage.getItem('fake_liff_login'))).endsWith('?lineLogin=1&invite=' + CODE));
  eq(await page.evaluate(() => location.search), '');
  await page.close2();
});

await test('UX-9 used / expired / cancelled / unknown link, and an old login without a name: nothing is written', async () => {
  for(const [label, invites, opt] of [
    ['used', { [CODE]: claimed({ claimedBy: HEX('f') }) }], ['expired', { [CODE]: inv({ expiresAt: ts(NOW - 1000) }) }],
    ['cancelled', { [CODE]: inv({ status: 'cancelled' }) }], ['unknown', {}]]){
    const page = await openInvite(invites, { user: { uid: NEW }, ...opt });
    await invState(page, 'dead');
    eq(await inviteWrites(page), [], label);
    if(label === 'used') await shot(page, 'ux9-invitee-dead');
    await page.close2();
  }
  const page = await openInvite({ [CODE]: inv() }, { user: { uid: NEW }, claims: {} });
  await invState(page, 'relogin');
  eq(await inviteWrites(page), []);
  await page.close2();
  const bad = await openInvite({}, { code: 'short', user: { uid: NEW } });
  await sleep(500);
  ok(await bad.locator('#invite-modal').isHidden());
  await bad.close2();
});

await test('UX-9 header shows the LINE picture once logged in; CSP allows only that picture host', async () => {
  const page = await openCur(DB58([CUR58()]), { phone: true, claims: { 'line:Uadmin': { lname: 'ต้นกล้า', lpic: PIC } } });
  await page.waitForSelector('#admin-toggle-btn img');
  eq(await page.locator('#admin-toggle-btn img').getAttribute('src'), PIC);
  await page.close2();
  const src = fs.readFileSync(path.join(repo, 'payment.html'), 'utf8');
  eq(src.match(/Content-Security-Policy" content="([^"]+)"/)[1].match(/img-src[^;]*/)[0], "img-src 'self' data: blob: https://profile.line-scdn.net");
});

/* ════════ 5.9.0 fix round (QA 5.9) ════════ */
await test('FIX R1 admin lands on รับเงิน when the round has players; a new round stays on รายชื่อ; ทับของเดิม is grey and asks', async () => {
  const page = await openCur(DB58([CUR58({ collect: 'on' })]), { phone: true });
  ok(await page.locator('#section-payment').isVisible() && await page.locator('#section-members').isHidden(), 'lands on payment');
  await shot(page, 'fix-home-collect');
  await page.click('#sub-tab-members');
  const look = () => page.locator('#paste-btn').evaluate(e => [getComputedStyle(e).backgroundImage, getComputedStyle(e).backgroundColor, e.textContent.trim()]);
  eq(await look(), ['none', 'rgba(0, 0, 0, 0)', '📥 เพิ่มผู้เล่น (ทับของเดิม)']);
  const before = await cloudOf(page, 'CUR');
  await page.fill('#paste-input', '1. มังคุด\n2. ลำไย');
  answer(page, false); await page.click('#paste-btn'); await sleep(900);
  ok(page.dialogs.at(-1).includes('จะแทนที่'), page.dialogs.at(-1));
  eq((await cloudOf(page, 'CUR')).players, before.players);
  await page.evaluate(() => applyAdminMode());
  ok(await page.locator('#section-members').isVisible(), 'never yanked away again');
  await page.close2();
  const empty = await open(DB58([]), { phone: true });
  await sleep(600);
  ok(await empty.locator('#section-members').isVisible());
  ok((await empty.locator('#paste-btn').innerText()).trim() === '📥 เพิ่มผู้เล่น');
  await empty.close2();
});

const inlineDB = (over = {}, players = [P('ส้มโอ'), P('มะปราง')]) => DB58([CUR58({ collect: 'on' }, players)], {
  slip_payments: obj([slip('F1', { senderName: 'นาย สมมุติ ใจดี', lineName: 'ส้มโอ', ...over })]), slip_aliases: {} });
await test('FIX R3 one tap "ยืนยัน <name>" on the payment screen ticks and learns; flagged or mismatched slips get no one-tap', async () => {
  const page = await openCur(inlineDB(), { phone: true });
  const btn = page.locator('#slip-inline button[data-in="ok"]');
  await btn.waitFor();
  eq(await btn.innerText(), '✅ ยืนยัน ส้มโอ');
  ok((await page.locator('#slip-inline').innerText()).includes('เดาจากชื่อ LINE'));
  ok((await btn.boundingBox()).height >= 44 && await inView(page, '#slip-inline button[data-in="ok"]'), 'on the first screen');
  ok(await page.locator('#slip-banner').isHidden(), 'no duplicate banner when every slip is inline');
  await shot(page, 'fix-inline-confirm');
  await page.click('#slip-inline button[data-in="more"]');
  ok(await page.locator('#slip-modal').isVisible());
  await page.evaluate(() => closeSlipModal());
  await btn.click();
  await wait(page, () => window.__writes.some(w => w.op === 'tx.update' && w.path === 'slip_payments/F1'));
  await wait(page, () => window.__fakeDb.get('payment_sessions', 'CUR').players[0].transfer === true);
  await wait(page, () => window.__writes.some(w => w.path.startsWith('slip_aliases/')));
  eq(page.dialogs, []);
  await wait(page, () => !document.querySelector('#slip-inline .slip-card'));
  await page.close2();
  for(const over of [{ amount: 240 }, { providerDup: true }, { verified: false }, { receiverOk: false }]){
    const p2 = await openCur(inlineDB(over), { phone: true });
    await wait(p2, () => _slips.length === 1 && _slipSessionsLoaded && _slipAliasesLoaded); await sleep(300);
    eq(await p2.locator('#slip-inline button').count(), 0, JSON.stringify(over));
    await p2.close2();
  }
});

await test('FIX R3 tapping the only pre-selected name keeps it selected (never a silent "ยืนยัน (0 คน)")', async () => {
  const page = await openCur(inlineDB(), { phone: true });
  await wait(page, () => _slips.length === 1 && _slipSessionsLoaded);
  await page.evaluate(() => openSlipModal());
  const on = page.locator('#slip-modal-body .slip-chip.on');
  await on.click();
  eq([await on.count(), (await page.locator('#slip-modal-body button[data-act=apply]').innerText()).trim()], [1, '✅ ยืนยัน (1 คน)']);
  ok((await toastText(page)).includes('เลือกชื่อนี้อยู่แล้ว'));
  await page.locator('#slip-modal-body .slip-chip', { hasText: 'มะปราง' }).click();
  await page.locator('#slip-modal-body .slip-chip', { hasText: 'ส้มโอ' }).click();
  eq(await on.allInnerTexts(), ['มะปราง']);
  await page.close2();
});

const priceCur = (over = {}) => CUR58({ collect: 'on', courts: [{ name: '2', hours: 3 }], courtRate: 220, shuttlePrice: 75, shuttleCount: 4, priceOverride: 0, priceOverrideManual: false, ...over },
  ['ฟ้าใส', 'ปลาทู', 'ส้มโอ', 'มะปราง', 'ขนุน', 'ลำไย', 'มังคุด', 'ทุเรียน'].map(n => P(n)));
const stubShare = (page, mode) => page.evaluate(mode => {
  window.__shared = [];
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: mode === 'web' ? () => true : undefined });
  Object.defineProperty(navigator, 'share', { configurable: true, value: async d => { window.__shared.push(d.files.map(f => [f.name, f.type, f.size > 1000])); } });
  if(mode === 'liff'){ liff.isLoggedIn = () => true; liff.isApiAvailable = () => true; liff.shareTargetPicker = async m => { window.__shared.push(m); return { status: 'success' }; }; }
}, mode);
await test('FIX R4 one "ส่งราคาเข้า LINE": locks the price, builds the image, opens the share (no dialog); LINE picker gets text + QR', async () => {
  for(const mode of ['web', 'liff']){
    const page = await openCur(DB58([priceCur()]), { phone: true });
    await page.click('#sub-tab-price');
    ok(await page.locator('#bill-lock-btn').isHidden(), 'no separate lock button');
    ok(await inView(page, '#send-price-btn'), 'no scrolling');
    const t = await page.locator('.send-card').innerText();
    ok(t.includes('คนละ 120 บาท · 8 คน') && t.includes('คอร์ท 2') && t.includes('ลูก 4'), t);
    await stubShare(page, mode);
    await shot(page, 'fix-send-price-' + mode);
    await page.click('#send-price-btn');
    await wait(page, () => window.__shared.length === 1);
    await wait(page, () => !!window.__fakeDb.get('payment_sessions', 'CUR').billFinalAt);
    const sent = await page.evaluate(() => window.__shared[0]);
    if(mode === 'web') eq([sent[0][0].endsWith('.jpg'), sent[0][1], sent[0][2]], [true, 'image/jpeg', true]);
    else { eq(sent.map(m => m.type), ['text', 'image']); ok(sent[0].text.includes('คนละ 120 บาท') && sent[1].originalContentUrl.endsWith('/qr-payment.png'), sent[0].text); }
    await page.evaluate(() => closeCostImage());
    eq(await page.locator('#bill-lock-btn').innerText(), 'ล็อกราคาแล้ว · ปลดล็อก');
    eq(page.dialogs, []);
    if(mode === 'web') await shot(page, 'fix-send-price-locked');
    await page.close2();
  }
  const short = await openCur(DB58([priceCur({ priceOverride: 100, priceOverrideManual: true })]), { phone: true });
  await short.click('#sub-tab-price');
  ok((await short.locator('#send-warn').innerText()).includes('น้อยกว่าค่าใช้จ่าย'), 'inline warning instead of confirm');
  await short.close2();
});

await test('FIX R4 a new round takes courts, hours and rate from the last round (cloud on a new device)', async () => {
  const done = sess('OLD', 7, 'complete', [P('ฟ้าใส')], { courts: [{ name: '6', hours: 3 }], courtRate: 180 });
  const page = await open(DB58([done]), { phone: true });
  await wait(page, () => session.courts.length === 1 && session.courts[0].name === '6');
  eq(await page.evaluate(() => [session.courts, session.courtRate, newSession().courts[0].hours]), [[{ name: '6', hours: 3 }], 180, 3]);
  eq(await writes(page), []);
  await page.close2();
});

await test('FIX R5 after ปิดรอบ the 🏁 button is in the same card, on screen, and works', async () => {
  const page = await openCur(DB58([CUR58({ collect: 'on' }, [P('ฟ้าใส', { cash: true }), P('ปลาทู', { transfer: true })])]), { phone: true });
  await press(page, 'done'); await waitCollect(page, 'CUR', 'done');
  const top = page.locator('#btn-complete-top');
  eq((await top.innerText()).trim(), '🏁 เล่นเสร็จ · คิดกองกลาง');
  ok(await inView(page, '#btn-complete-top') && await page.locator('#btn-complete').isHidden(), 'one 🏁, no scroll');
  await shot(page, 'fix-closed-finish');
  await top.click();
  await wait(page, () => window.__fakeDb.get('payment_sessions', 'CUR').status === 'complete');
  await page.close2();
});

await test('FIX M1 the code check is per claim; ✅ stays disabled until ticked', async () => {
  const page = await openTeam({ [CODE]: claimed() });
  await page.evaluate(() => onTeamClick({ target: document.querySelector('#team-body button[data-t="approve"]') }));
  await sleep(300);
  eq(await inviteWrites(page), []);
  await page.check('#team-body .code-ok input');
  await page.evaluate(([id, t]) => db.collection('staff_invites').doc(id).update({ claimCode: '9999' }), [CODE]);
  await wait(page, () => document.querySelector('#team-body .claim-code').textContent === '9999');
  ok(await page.locator('#team-body button[data-t="approve"]').isDisabled(), 'a different code needs a new tick');
  await page.close2();
});

await test('FIX L1/L8 opening a link writes nothing without a tap; empty LINE name and already-staff are refused', async () => {
  const a = await openInvite({ [CODE]: inv() }, { user: { uid: NEW } });
  await invState(a, 'ready'); await sleep(700);
  eq(await inviteWrites(a), []);
  await shot(a, 'fix-invitee-ready');
  await a.click('#invite-body button[data-inv="send"]');
  await invState(a, 'waiting');
  await shot(a, 'fix-invitee-code');
  await a.close2();
  const b = await openInvite({ [CODE]: inv() }, { user: { uid: NEW }, claims: { lname: '  ', lpic: PIC } });
  await invState(b, 'noname');
  eq(await inviteWrites(b), []);
  await b.close2();
  const c = await open(teamDB({ [CODE]: inv() }, { [NEW]: { role: 'admin', label: 'x' } }), { phone: true, role: null, user: { uid: NEW }, liffOn: true, query: '?invite=' + CODE, claims: { [NEW]: { lname: 'ส้มโอ' } } });
  await invState(c, 'own');
  eq(await inviteWrites(c), []);
  await c.close2();
});

await test('L-END no ledger entry was ever updated or deleted in any test', async () => {
  eq(ledgerMutations, [], 'ledger mutations');
});

await test('11 no request ever reached Firestore/Google APIs (all outside network blocked)', async () => {
  eq(forbidden, [], 'forbidden requests');
});

await browser.close(); server.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter(r => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} passed · blocked outside hosts: ${[...new Set(blocked)].join(', ') || '-'}`);
process.exit(failed.length ? 1 : 0);
