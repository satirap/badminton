// payment.html จริง + Firebase SDK จริง + /api/auth จริง → Auth/Firestore emulator (LIFF และ LINE verify ปลอม · ไม่มี network อื่น)
import { createRequire } from 'node:module';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { handleAuthRequest } from '../../../linebot/lib/auth.js';
import { makeSaJson, fakeFetch } from '../../../linebot/test/helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const NM = path.join(here, 'node_modules/firebase/');
const P = 'demo-badminton', FS = `http://127.0.0.1:8089/v1/projects/${P}/databases/(default)/documents`;
const AUTH_URL = 'https://bot.example.test/api/auth';
const SA = await makeSaJson();

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-'));
const src = fs.readFileSync(path.join(here, '../../../payment.html'), 'utf8');
assert.match(src, /const AUTH_URL = '[^']*';/);
// CSP ของจริง + อนุญาต emulator / AUTH_URL ปลอมในสำเนาเทสต์เท่านั้น
fs.writeFileSync(path.join(tmp, 'payment.html'), src.replace("connect-src 'self'", "connect-src 'self' http://127.0.0.1:8089 ws://127.0.0.1:8089 http://127.0.0.1:9099")
  .replaceAll('https://badminton-linebot.vercel.app', new URL(AUTH_URL).origin).replace(/const AUTH_URL = '[^']*';/, `const AUTH_URL = '${AUTH_URL}';`));
const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); fs.createReadStream(path.join(tmp, 'payment.html')).pipe(r); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const enc = v => v === null ? { nullValue: null } : v instanceof Date ? { timestampValue: v.toISOString() } : typeof v === 'boolean' ? { booleanValue: v }
  : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'string' ? { stringValue: v }
  : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
const OWNER = { authorization: 'Bearer owner', 'content-type': 'application/json' };
const seed = async (p, d) => { const r = await fetch(`${FS}/${p}`, { method: 'PATCH', headers: OWNER, body: JSON.stringify({ fields: enc(d).mapValue.fields }) }); assert.ok(r.ok, 'seed ' + r.status); };
const readDoc = async p => (await fetch(`${FS}/${p}`, { headers: OWNER })).json();
const decV = v => 'mapValue' in v ? decF(v.mapValue.fields) : 'arrayValue' in v ? (v.arrayValue.values || []).map(decV)
  : 'integerValue' in v ? Number(v.integerValue) : 'nullValue' in v ? null : Object.values(v)[0];
const decF = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, decV(v)]));
const dec = d => decF(d.fields);
const ledgerRaw = async sid => ((await readDoc(`payment_sessions/${sid}/ledger`)).documents || []).map(d => [d.name.split('/').pop(), dec(d)]);
/** id ลงท้ายด้วยเลขเวลา → แปลงเป็นลำดับ 1,2,… ต่อผู้เล่น */
const ledgerOf = async sid => { const all = await ledgerRaw(sid), ks = {};
  all.forEach(([, e]) => (ks[e.pid] ||= new Set()).add(e.k));
  return Object.fromEntries(all.map(([id, e]) => { const i = [...ks[e.pid]].sort((a, b) => a - b).indexOf(e.k) + 1;
    return e.k > 1e12 ? [id.replace(/_\d+$/, '_' + i), { ...e, k: i }] : [id, e]; })); };

await fetch(`http://127.0.0.1:8089/emulator/v1/projects/${P}/databases/(default)/documents`, { method: 'DELETE' });
// โหลด rules จริงของ repo เข้า emulator (firebase.json อ้างไฟล์นอกโฟลเดอร์ไม่ได้)
const put = await fetch(`http://127.0.0.1:8089/emulator/v1/projects/${P}:securityRules`, { method: 'PUT',
  body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: fs.readFileSync(path.join(here, '../../../firestore.rules'), 'utf8') }] } }) });
assert.ok(put.ok, 'load rules ' + put.status);
const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const CUR = { date: today, dateDisplay: 'วันนี้', status: 'open', players: [{ id: 'p1', name: 'เอ', cash: false, transfer: false }, { id: 'p2', name: 'บี', cash: false, transfer: false }],
  courts: [{ name: '3', hours: 2 }], courtRate: 220, courtFee: 440, shuttlePrice: 75, shuttleCount: 2, shuttleCost: 150, totalCost: 590, memberEstimate: 2, priceOverride: 300, priceOverrideManual: false,
  billFinalAt: null, playStart: '', playEnd: '', gongklang: 10, perPerson: 300, cashCount: 0, transferCount: 0, totalCount: 2, paidCount: 0, cashAmount: 0, transferAmount: 0, totalAmount: 600,
  createdAt: new Date(Date.now() - 3600e3), updatedAt: new Date(Date.now() - 60e3), lastWriterId: 'w_admin', lastWriteId: 1 };
await seed('payment_sessions/CUR', CUR);
await seed('payment_sessions/DONE', { ...CUR, status: 'complete', dateDisplay: 'รอบจบแล้ว', completedAt: new Date(Date.now() - 86400e3) });

const PATCH_JS = `;(function(){ const o = firebase.initializeApp; firebase.initializeApp = function(c){ const a = o.call(this, { ...c, projectId: '${P}', apiKey: 'fake-api-key' });
  firebase.firestore().useEmulator('127.0.0.1', 8089); firebase.auth().useEmulator('http://127.0.0.1:9099', { disableWarnings: true }); return a; }; })();`;
const LIFF_STUB = `window.liff = { init: async () => {}, isLoggedIn: () => true, isInClient: () => true, logout(){}, login(){},
  getIDToken: () => 'idtoken:' + window.__SUB, getDecodedIDToken: () => ({ exp: Date.now() / 1000 + 3600 }), isApiAvailable: () => false };`;
const INVITEE = 'U' + 'e'.repeat(32);
const PROFILE = { [INVITEE]: { name: 'ส้มโอ 🍊', picture: 'https://profile.line-scdn.net/test-pic' } };   // ชื่อ/รูปสมมุติจาก "LINE"
const line = fakeFetch([['POST', /api\.line\.me\/oauth2\/v2\.1\/verify/, c => ({ json: { iss: 'https://access.line.me', aud: '1234567890',
  sub: new URLSearchParams(c.body).get('id_token').split(':')[1], exp: Date.now() / 1000 + 600, ...(PROFILE[new URLSearchParams(c.body).get('id_token').split(':')[1]] || {}) } })]]);

const browser = await chromium.launch();
const cspViolations = [];
async function open(sub, sid = 'CUR', ctxOpts = {}){
  const ctx = await browser.newContext(ctxOpts); const page = await ctx.newPage();
  page.on('dialog', d => d.accept());
  const logs = [], errors = [];
  page.on('console', m => { logs.push(m.type() + ' ' + m.text()); if(/Content Security Policy/i.test(m.text())) cspViolations.push(m.text()); });
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(s => { window.__SUB = s; }, sub);
  await page.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url());
    if(u.hostname === '127.0.0.1') return route.continue();
    if(req.url() === AUTH_URL){
      const r = await handleAuthRequest(new Request(AUTH_URL, { method: req.method(), headers: await req.allHeaders().then(h => ({ origin: h.origin, 'content-type': 'application/json' })), body: req.postData() }),
        { LINE_LOGIN_CHANNEL_ID: '1234567890', GOOGLE_SERVICE_ACCOUNT_JSON: SA.json, ALLOWED_ORIGIN: origin }, { fetchFn: line });
      return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: await r.text() });
    }
    if(u.hostname === 'static.line-scdn.net') return route.fulfill({ contentType: 'application/javascript', body: LIFF_STUB });
    const m = u.pathname.match(/firebasejs\/[\d.]+\/(firebase-[a-z]+-compat\.js)$/);
    if(m) return route.fulfill({ contentType: 'application/javascript', body: fs.readFileSync(NM + m[1], 'utf8') + (m[1] === 'firebase-auth-compat.js' ? PATCH_JS : '') });
    return route.abort();
  });
  await page.goto(origin + '/payment.html');
  await booted(page, sid);
  page.logs = logs; page.errors = errors;
  return page;
}
const booted = (page, sid = 'CUR') => page.waitForFunction(id => typeof _booted !== 'undefined' && _booted && session && (id === null || session.id === id), sid, { timeout: 20000 });
const denied = page => page.logs.filter(l => /PERMISSION_DENIED|permission-denied|insufficient permissions/i.test(l));
/** เส้นทาง go-live จริง: login → เห็น uid → เจ้าของสร้าง app_admins → โหลดหน้าใหม่ */
async function loginAndGrant(page, sub, role){
  await page.click('#admin-toggle-btn');
  await page.click('#auth-body button[data-act="line"]');
  await page.waitForFunction(() => document.getElementById('auth-body').innerText.includes('ยังไม่มีสิทธิ์'), null, { timeout: 15000 });
  await page.evaluate(() => closeAuthSheet());
  await page.click('#menu-btn');                              // ☰ → ข้อมูลระบบ (ที่เดียวที่เห็นรหัสบัญชี)
  await page.click('#menu-body button[data-menu="sys"]');
  assert.equal(await page.locator('#sys-body .auth-uid').innerText(), 'line:' + sub);
  if(!role) return;
  await seed('app_admins/line:' + sub, { role });
  await page.reload(); await booted(page);
}
const attempt = page => page.evaluate(async () => { const out = [];
  for(const [n, f] of [['delete', () => db.collection('payment_sessions').doc('CUR').delete()],
    ['complete', () => db.collection('payment_sessions').doc('CUR').set({ status: 'complete' }, { merge: true })],
    ['history', () => db.collection('payment_sessions').orderBy('date', 'desc').limit(5).get()],
    ['slips', () => db.collection('slip_payments').limit(1).get()]]){
    try{ await f(); out.push(n + ' ok'); }catch(e){ out.push(n + ' ' + e.code); }
  }
  return out; });
const ALL_DENIED = ['delete permission-denied', 'complete permission-denied', 'history permission-denied', 'slips permission-denied'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
async function check(name, fn){ try{ await fn(); console.log('PASS', name); }catch(e){ failed++; console.log('FAIL', name, '\n  ', e.message); } }

await check('E1 member (no login): boot writes nothing, no permission errors, cannot delete/complete', async () => {
  const page = await open('Umember');
  await sleep(3000);
  assert.deepEqual(denied(page), []);
  assert.equal((await readDoc('payment_sessions/CUR')).fields.lastWriteId.integerValue, '1');
  assert.ok(!(await page.locator('#autosave-label').textContent()).includes('⚠️'));
  assert.deepEqual(await attempt(page), ALL_DENIED);
  await page.context().close();
});

await check('E2 cashier: LINE login → tick through the UI saves; delete/complete/history/slips denied', async () => {
  const page = await open('Ucash');
  await loginAndGrant(page, 'Ucash', 'cashier');
  await page.click('.player-card[data-player-id="p1"] .pay-btn-big.cash');
  await page.waitForFunction(() => document.getElementById('autosave-label').textContent.includes('☁️'));
  const d = await readDoc('payment_sessions/CUR');
  assert.equal(d.fields.players.arrayValue.values[0].mapValue.fields.cash.booleanValue, true);
  assert.equal(d.fields.cashCount.integerValue, '1');
  const p1 = dec(d).players[0];
  assert.ok(p1.payK > 1e12); assert.equal(p1.payAmt, 300);
  const led = await ledgerOf('CUR');
  assert.deepEqual(Object.keys(led), ['p_p1_1']);
  assert.deepEqual([led.p_p1_1.by, led.p_p1_1.byRole, led.p_p1_1.byLabel, led.p_p1_1.amount, led.p_p1_1.k], ['line:Ucash', 'cashier', '', 300, 1]);
  assert.deepEqual(denied(page), []);
  assert.deepEqual(await attempt(page), ALL_DENIED);
  await page.context().close();
});

await check('E3 admin: LINE login → history loads, deletes the completed session, no errors', async () => {
  const page = await open('Uadmin');
  await loginAndGrant(page, 'Uadmin', 'admin');
  await page.evaluate(() => switchTab('history'));
  await page.locator('#view-history [onclick^="deleteSession"]').first().click();
  for(let i = 0; i < 50 && !(await readDoc('payment_sessions/DONE')).error; i++) await sleep(100);
  assert.equal((await readDoc('payment_sessions/DONE')).error?.code, 404);
  assert.deepEqual(denied(page), []);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

await check('E4 LINE user without a role: sees uid, cannot write', async () => {
  const page = await open('Unobody');
  await loginAndGrant(page, 'Unobody', null);
  await page.evaluate(() => { togglePay('p2', 'cash'); return cloudSync(); });
  await sleep(1200);
  assert.deepEqual(denied(page), []);
  assert.deepEqual(await attempt(page), ALL_DENIED);
  await page.context().close();
});

/* ── แอดมิน: ประวัติรับเงิน / สมาชิก / บุฟเฟต์ (ใช้รอบ CUR5 แยก เพื่อไม่กระทบ E2) ── */
const until = async (fn, msg) => { for(let i = 0; i < 80; i++){ if(await fn()) return; await sleep(100); } throw new Error('timeout: ' + msg); };
const saved = page => page.waitForFunction(() => document.getElementById('autosave-label').textContent.includes('☁️') && _writeInFlight === 0);
async function adminOn(sid){
  await seed('app_admins/line:Uboss', { role: 'admin', label: 'ทดสอบ' });
  const page = await open('Uboss', sid);
  await page.click('#admin-toggle-btn');
  await page.click('#auth-body button[data-act="line"]');
  await page.waitForFunction(() => _adminMode);
  await sleep(500);
  return page;
}
const pay = async (page, pid, type) => { await page.evaluate(() => { switchSection('payment'); setPayFilter('all'); }); await page.click(`.player-card[data-player-id="${pid}"] .pay-btn-big.${type}`); };
// เหลือรอบเปิดรอบเดียว: ถ้ามีสองรอบ แอป (เดิม) จะสลับรอบเองระหว่างที่ยังมี write ค้าง
await seed('payment_sessions/CUR', { ...CUR, status: 'complete', completedAt: new Date() });
await seed('payment_sessions/CUR5', { ...CUR, dateDisplay: 'รอบทดสอบประวัติ', createdAt: new Date(Date.now() - 7200e3), updatedAt: new Date(Date.now() - 60e3),
  players: [{ id: 'p1', name: 'เอ', cash: false, transfer: false }, { id: 'p2', name: 'บี', cash: false, transfer: false }, { id: 'p3', name: 'ซี', cash: true, transfer: false }] });

await check('E5 admin: cash → transfer → delete writes append-only entries; legacy tick shows as legacy', async () => {
  const page = await adminOn('CUR5');
  await pay(page, 'p2', 'cash');
  await until(async () => (await ledgerOf('CUR5')).p_p2_1, 'p_p2_1');
  const firstId = (await ledgerRaw('CUR5')).find(([id]) => id.startsWith('p_p2_'))[0];
  const first = JSON.stringify(await readDoc('payment_sessions/CUR5/ledger/' + firstId));
  await pay(page, 'p2', 'transfer');
  await until(async () => (await ledgerOf('CUR5')).p_p2_2, 'p_p2_2');
  assert.deepEqual(Object.keys(await ledgerOf('CUR5')).sort(), ['p_p2_1', 'p_p2_2', 'r_p2_1']);
  assert.equal(JSON.stringify(await readDoc('payment_sessions/CUR5/ledger/' + firstId)), first);
  await saved(page);
  await page.evaluate(() => deletePlayer('p2'));
  await until(async () => (await ledgerOf('CUR5')).r_p2_2, 'r_p2_2');
  const r = (await ledgerOf('CUR5')).r_p2_2;
  assert.deepEqual([r.source, r.method, r.amount, r.byLabel], ['remove', 'transfer', 200, 'ทดสอบ']);
  await page.evaluate(() => openLedger(null));
  await page.waitForSelector('#lg-body .lg-p');
  assert.ok((await page.locator('#lg-body .lg-p[data-pid="p3"]').innerText()).includes('ระบบเดิม'));
  assert.deepEqual(denied(page), []);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

await check('E6 admin: 👤 new member is written with the link; not readable without login', async () => {
  const page = await adminOn('CUR5');
  await page.evaluate(() => openPayerModal('p1'));
  await page.click('#pm-mchips [data-mid="__new"]');
  await page.evaluate(() => savePayerModal());
  await until(async () => dec(await readDoc('payment_sessions/CUR5')).players[0].memberId, 'memberId');
  const mid = dec(await readDoc('payment_sessions/CUR5')).players[0].memberId;
  assert.equal(dec(await readDoc('member_roster/' + mid)).displayName, 'เอ');
  assert.equal((await fetch(`${FS}/member_roster/${mid}`)).status, 403);
  assert.deepEqual(denied(page), []);
  await page.context().close();
});

await check('E7 admin: ⚙️ buffet 180/3 with apply → settings + session snapshot; a tick records 180', async () => {
  const page = await adminOn('CUR5');
  await page.evaluate(() => openBillingModal());
  await page.waitForSelector('#billing-modal', { state: 'visible' });
  await page.check('input[name="bm-mode"][value="buffet"]');
  await page.fill('#bm-price', '180'); await page.fill('#bm-hours', '3'); await page.check('#bm-apply');
  await page.evaluate(() => saveBillingModal());
  await until(async () => dec(await readDoc('payment_sessions/CUR5')).billing, 'billing');
  assert.deepEqual(dec(await readDoc('payment_sessions/CUR5')).billing, { mode: 'buffet', price: 180, hours: 3 });
  assert.equal(dec(await readDoc('app_settings/billing')).buffetPrice, 180);
  await saved(page);
  await pay(page, 'p1', 'cash');
  await until(async () => (await ledgerOf('CUR5')).p_p1_1, 'p_p1_1');
  assert.equal((await ledgerOf('CUR5')).p_p1_1.amount, 180);
  assert.deepEqual(denied(page), []);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

/* ── 5.7.0 final fix round (repro จาก QA) ── */
const mk = ids => ids.map(id => ({ id, name: 'ชื่อ' + id, cash: false, transfer: false }));
const cloud = async sid => dec(await readDoc('payment_sessions/' + sid)).players;
let last = 'CUR5';
async function freshSession(sid, ids){   // เหลือรอบเปิดรอบเดียว
  await seed('payment_sessions/' + last, { ...CUR, status: 'complete', completedAt: new Date() }); last = sid;
  await seed('payment_sessions/' + sid, { ...CUR, createdAt: new Date(Date.now() - 1000), updatedAt: new Date(), players: mk(ids) });
}
async function staff(sub, role, sid){
  await seed('app_admins/line:' + sub, { role, label: sub });
  const page = await open(sub, sid);
  await page.click('#admin-toggle-btn');
  await page.click('#auth-body button[data-act="line"]');
  await page.waitForFunction(r => _role === r, role);
  await sleep(500);
  return page;
}
const has = async (sid, prefix) => Object.keys(await ledgerOf(sid)).some(k => k.startsWith(prefix));

await check('E8 QA1: stale offline overwrite, then re-tick saves, and so does everything after it', async () => {
  await freshSession('S8', ['p1', 'p2', 'p3']);
  const A = await staff('Uboss', 'admin', 'S8'), C = await staff('Ucash8', 'cashier', 'S8');
  await C.evaluate(() => db.disableNetwork());
  await pay(A, 'p1', 'cash'); await until(() => has('S8', 'p_p1_'), 'p1'); await saved(A);
  await pay(C, 'p2', 'cash'); await sleep(500); await C.evaluate(() => db.enableNetwork());
  await until(async () => (await cloud('S8'))[1].cash === true, 'C lands');
  assert.equal((await cloud('S8'))[0].cash, false, 'stale overwrite reproduced');
  await A.waitForFunction(() => session.players[0].cash === false);
  await pay(A, 'p1', 'cash'); await sleep(1500); await pay(A, 'p3', 'transfer'); await sleep(1500);
  const p = await cloud('S8');
  assert.deepEqual([p[0].cash, p[2].transfer], [true, true]);
  assert.deepEqual(denied(A), []);
  await A.context().close(); await C.context().close();
});

for(const who of ['admin', 'cashier']) await check(`E9 QA2: paid state resurrected after a reversal -> ${who} untick sticks, one reversal only`, async () => {
  const sid = 'S9' + who;
  await freshSession(sid, ['p1', 'p2']);
  const A = await staff('Uboss', 'admin', sid), C = await staff('Ucash9', 'cashier', sid);
  await pay(A, 'p1', 'cash'); await until(() => has(sid, 'p_p1_'), 'p'); await saved(A);
  await C.waitForFunction(() => session.players[0].cash === true);
  await C.evaluate(() => db.disableNetwork());
  await pay(A, 'p1', 'cash'); await until(() => has(sid, 'r_p1_'), 'r'); await saved(A);
  await pay(C, 'p2', 'cash'); await sleep(500); await C.evaluate(() => db.enableNetwork());
  await until(async () => (await cloud(sid))[1].cash === true, 'C lands');
  assert.equal((await cloud(sid))[0].cash, true, 'resurrected');
  const X = who === 'admin' ? A : await staff('Ucash9b', 'cashier', sid);
  await X.waitForFunction(() => session.players[0].cash === true);
  await pay(X, 'p1', 'cash');
  await until(async () => (await cloud(sid))[0].cash === false, 'untick sticks');
  assert.equal(Object.keys(await ledgerOf(sid)).filter(k => k.startsWith('r_p1_')).length, 1);
  for(const pg of new Set([A, C, X])) await pg.context().close();
});

await check('E10 QA3: current-session slip with a denied ledger write stays "new" and unticked', async () => {
  await freshSession('S10', ['p1', 'p2']);
  const A = await staff('Uboss', 'admin', 'S10');
  await seed('slip_payments/Q3', { status: 'new', amount: 300, senderName: 'ผู้โอนทดสอบ', verified: false, receivedAt: new Date() });
  await seed('app_admins/line:Uboss', { role: 'admin', label: 'ชื่อใหม่' });   // label เปลี่ยน → rules ปฏิเสธรายการรับเงิน
  await A.evaluate(() => slipApply({ id: 'Q3', amount: 300 }, [{ sid: 'S10', pid: 'p1' }], false));
  await sleep(1500);
  assert.equal(dec(await readDoc('slip_payments/Q3')).status, 'new');
  assert.equal((await cloud('S10'))[0].transfer, false);
  await seed('app_admins/line:Uboss', { role: 'admin', label: 'Uboss' });
  await A.evaluate(() => slipApply({ id: 'Q3', amount: 300 }, [{ sid: 'S10', pid: 'p1' }], false));
  await until(async () => dec(await readDoc('slip_payments/Q3')).status === 'applied', 'applied');
  assert.equal((await cloud('S10'))[0].transfer, true);
  assert.equal(await has('S10', 'p_p1_'), true);
  await A.context().close();
});

await check('E11 S5: CSP blocks nothing (desktop + phone UA) and the login is not persisted in IndexedDB', async () => {
  await freshSession('S11', ['p1']);
  const page = await open('Uphone', 'S11', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Line/14.0.0' });
  await seed('app_admins/line:Uphone', { role: 'admin', label: 'มือถือ' });
  await page.click('#admin-toggle-btn'); await page.click('#auth-body button[data-act="line"]');
  await page.waitForFunction(() => _adminMode);
  await sleep(1500);
  assert.equal(await page.evaluate(() => Object.keys(sessionStorage).some(k => k.startsWith('firebase:authUser'))), true);
  const stored = await page.evaluate(() => new Promise(res => { const r = indexedDB.open('firebaseLocalStorageDb');
    r.onsuccess = () => { const d = r.result; if(!d.objectStoreNames.length) return res(0);
      const q = d.transaction(d.objectStoreNames[0]).objectStore(d.objectStoreNames[0]).getAll();
      q.onsuccess = () => res(q.result.filter(x => String(x.fbase_key).startsWith('firebase:authUser')).length); }; r.onerror = () => res(0); }));
  assert.equal(stored, 0);
  assert.deepEqual(cspViolations, []);
  await page.context().close();
});

/* ── 5.8.0: สองแอดมินกดพร้อมกัน (SDK + rules จริง) ── */
const amountP = players => players.map(p => [p.id, p.cash, p.transfer]);
const slipBoth = (A, B, a, b) => Promise.all([[A, a], [B, b]].map(([pg, [id, pid]]) =>
  pg.evaluate(([id, sid, pid]) => slipApply({ id, amount: 300 }, [{ sid, pid }], false), [id, SID, pid])));
let SID;
const newSlip = id => seed('slip_payments/' + id, { status: 'new', amount: 300, senderName: 'ผู้โอนทดสอบ', verified: false, receivedAt: new Date() });
const slipStatus = async id => dec(await readDoc('slip_payments/' + id)).status;

for(let round = 1; round <= 3; round++) await check(`E12.${round} two admins confirm the SAME slip at once: one wins, one tick, one pay entry`, async () => {
  SID = 'S12' + round;
  await freshSession(SID, ['p1', 'p2']);
  const A = await staff('Uboss', 'admin', SID), B = await staff('Uboss2', 'admin', SID);
  await newSlip('DUP' + round);
  const out = await slipBoth(A, B, ['DUP' + round, 'p1'], ['DUP' + round, 'p1']);
  assert.deepEqual(out.sort(), [false, true]);
  assert.equal(await slipStatus('DUP' + round), 'applied');
  assert.deepEqual(amountP(await cloud(SID)), [['p1', false, true], ['p2', false, false]]);
  assert.equal(Object.keys(await ledgerOf(SID)).length, 1);
  await A.context().close(); await B.context().close();
});

await check('E13 two admins confirm TWO slips for the same player at once: one applies, the other slip stays new', async () => {
  SID = 'S13';
  await freshSession(SID, ['p1', 'p2']);
  const A = await staff('Uboss', 'admin', SID), B = await staff('Uboss2', 'admin', SID);
  await newSlip('X1'); await newSlip('X2');
  const out = await slipBoth(A, B, ['X1', 'p1'], ['X2', 'p1']);
  assert.deepEqual(out.sort(), [false, true]);
  assert.deepEqual([await slipStatus('X1'), await slipStatus('X2')].sort(), ['applied', 'new']);
  assert.equal(Object.keys(await ledgerOf(SID)).length, 1);
  await A.context().close(); await B.context().close();
});

await check('E14 two admins confirm slips for DIFFERENT players at once: both ticks survive', async () => {
  SID = 'S14';
  await freshSession(SID, ['p1', 'p2']);
  const A = await staff('Uboss', 'admin', SID), B = await staff('Uboss2', 'admin', SID);
  await newSlip('Y1'); await newSlip('Y2');
  assert.deepEqual(await slipBoth(A, B, ['Y1', 'p1'], ['Y2', 'p2']), [true, true]);
  assert.deepEqual(amountP(await cloud(SID)), [['p1', false, true], ['p2', false, true]]);
  assert.equal(Object.keys(await ledgerOf(SID)).length, 2);
  await A.context().close(); await B.context().close();
});

await check('E15 two admins tick the SAME player by hand at once: player stays paid, others untouched, both pays on record', async () => {
  SID = 'S15';
  await freshSession(SID, ['p1', 'p2']);
  const A = await staff('Uboss', 'admin', SID), B = await staff('Uboss2', 'admin', SID);
  await A.evaluate(() => switchSection('payment')); await B.evaluate(() => switchSection('payment'));
  await Promise.all([pay(A, 'p1', 'cash'), pay(B, 'p1', 'cash')]);
  await sleep(500);
  for(const pg of [A, B]) await pg.waitForFunction(() => _writeInFlight === 0 && !_syncTimer);
  await sleep(1500);
  assert.deepEqual(amountP(await cloud(SID)), [['p1', true, false], ['p2', false, false]]);
  const n = Object.values(await ledgerOf(SID)).filter(e => e.op === 'pay').length;
  assert.ok(n >= 1 && n <= 2, 'pay entries ' + n);
  console.log('     pay entries for the double tick:', n);
  await A.context().close(); await B.context().close();
});

await check('E16 start / ปิดรอบ / bulk close of 30 old rounds / undo pass the real rules (batched writes)', async () => {
  SID = 'S16';
  await freshSession(SID, ['p1']);
  for(let i = 0; i < 30; i++) await seed('payment_sessions/OLD' + i, { ...CUR, status: 'complete', date: '2026-05-01', completedAt: new Date() });
  await seed('payment_sessions/NEXT', { ...CUR, status: 'complete', date: '2027-01-04', completedAt: new Date() });
  const A = await staff('Uboss', 'admin', SID);
  await A.evaluate(() => setCollect('on'));
  assert.equal(dec(await readDoc('payment_sessions/' + SID)).collect, 'on');
  await A.evaluate(() => setCollect('done'));
  assert.equal(dec(await readDoc('payment_sessions/' + SID)).collect, 'done');
  await A.evaluate(() => bulkCloseOld());
  const d = dec(await readDoc('payment_sessions/OLD29'));
  assert.equal(d.collect, 'done'); assert.ok(d.collectDoneBulk);
  assert.equal(dec(await readDoc('payment_sessions/NEXT')).collect, undefined);
  await A.evaluate(() => bulkUndo());
  const u = dec(await readDoc('payment_sessions/OLD29'));
  assert.deepEqual([u.collect, u.collectDoneBulk, u.collectDoneAt, u.players.length], [undefined, undefined, undefined, 2]);
  await A.context().close();
});

await check('E12 invite end to end (real SDK + real /api/auth claims + real rules): create → claim → approve → tick → revoke', async () => {
  for(const id of ['CUR5', 'OPEN12']) await seed('payment_sessions/' + id, { ...CUR, status: 'complete', completedAt: new Date() });
  await seed('app_admins/line:Usup', { role: 'admin', super: true, label: 'ต้นกล้า' });
  const S = await open('Usup', null);
  await S.click('#admin-toggle-btn'); await S.click('#auth-body button[data-act="line"]');
  await S.waitForFunction(() => _adminMode && _super);
  await S.click('#menu-btn'); await S.click('#menu-body button[data-menu="team"]');
  await S.click('#team-body button[data-t="new"]'); await S.click('#invite-send');
  await S.waitForSelector('#invite-new-body .invite-link');
  const code = (await S.locator('#invite-new-body .invite-link').innerText()).split('invite=')[1];
  await S.evaluate(() => closeInviteNew());
  await seed('payment_sessions/OPEN12', { ...CUR, dateDisplay: 'รอบทดสอบเชิญ', createdAt: new Date() });

  const N = await open(INVITEE, null);
  await N.goto(origin + '/payment.html?invite=' + code);
  await N.click('#invite-body button[data-inv="login"]');
  await N.waitForSelector('#invite-body[data-state="ready"]', { timeout: 15000 });
  assert.equal(dec(await readDoc('staff_invites/' + code)).status, 'open', 'no claim without a tap');
  await N.click('#invite-body button[data-inv="send"]');
  await N.waitForSelector('#invite-body[data-state="waiting"]', { timeout: 15000 });
  const shown = await N.locator('#invite-code').innerText();
  let inv = dec(await readDoc('staff_invites/' + code));
  assert.deepEqual([inv.status, inv.claimedBy, inv.claimName, inv.claimPic], ['claimed', 'line:' + INVITEE, 'ส้มโอ 🍊', 'https://profile.line-scdn.net/test-pic']);
  assert.equal(await N.evaluate(() => _role), '', 'an invite alone grants nothing');

  assert.equal(inv.claimCode, shown);
  assert.equal(inv.createdBy, undefined);
  await S.waitForSelector(`#team-body [data-invite="${code}"] .claim-code`);
  assert.equal(await S.locator(`#team-body [data-invite="${code}"] .claim-code`).innerText(), shown);
  await S.check(`#team-body [data-invite="${code}"] .code-ok input`);
  await S.click(`#team-body [data-invite="${code}"] button[data-t="approve"]`);
  await N.waitForSelector('#invite-body[data-state="done"]', { timeout: 15000 });
  await N.waitForFunction(() => _cashierMode);
  inv = dec(await readDoc('staff_invites/' + code));
  const staff = dec(await readDoc('app_admins/line:' + INVITEE));
  assert.deepEqual([inv.status, inv.approvedCode, staff.role, staff.label, staff.grantedBy, staff.inviteId], ['approved', shown, 'cashier', 'ส้มโอ 🍊', 'line:Usup', code]);
  const log = dec(await readDoc('role_log/' + staff.logId));
  assert.deepEqual([log.by, log.target, log.role, log.prevRole], ['line:Usup', 'line:' + INVITEE, 'cashier', '']);

  const revoke = `#team-body .team-row[data-uid="line:${INVITEE}"] button[data-t="revoke"]`;
  await S.click(revoke); await S.click(revoke);
  await until(async () => dec(await readDoc('app_admins/line:' + INVITEE)).role === 'member', 'revoked');
  await S.waitForFunction(id => !document.querySelector(`#team-body .team-row[data-uid="${id}"]`), 'line:' + INVITEE);
  assert.equal(await N.evaluate(() => db.collection('payment_sessions').doc('OPEN12').update({ players: [] }).then(() => 'ok', e => e.code)), 'permission-denied');
  assert.deepEqual(S.errors.concat(N.errors), []);
  await S.context().close(); await N.context().close();
});

await browser.close(); server.close();
process.exit(failed ? 1 : 0);
