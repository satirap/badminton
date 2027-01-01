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
fs.writeFileSync(path.join(tmp, 'payment.html'), src.replace(/const AUTH_URL = '[^']*';/, `const AUTH_URL = '${AUTH_URL}';`));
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
const ledgerOf = async sid => Object.fromEntries(((await readDoc(`payment_sessions/${sid}/ledger`)).documents || []).map(d => [d.name.split('/').pop(), dec(d)]));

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
const line = fakeFetch([['POST', /api\.line\.me\/oauth2\/v2\.1\/verify/, c => ({ json: { iss: 'https://access.line.me', aud: '1234567890',
  sub: new URLSearchParams(c.body).get('id_token').split(':')[1], exp: Date.now() / 1000 + 600 } })]]);

const browser = await chromium.launch();
async function open(sub, sid = 'CUR'){
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  page.on('dialog', d => d.accept());
  const logs = [], errors = [];
  page.on('console', m => logs.push(m.type() + ' ' + m.text()));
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
const booted = (page, sid = 'CUR') => page.waitForFunction(id => typeof _booted !== 'undefined' && _booted && session && session.id === id, sid, { timeout: 20000 });
const denied = page => page.logs.filter(l => /PERMISSION_DENIED|permission-denied|insufficient permissions/i.test(l));
/** เส้นทาง go-live จริง: login → เห็น uid → เจ้าของสร้าง app_admins → โหลดหน้าใหม่ */
async function loginAndGrant(page, sub, role){
  await page.click('#admin-toggle-btn');
  await page.click('#auth-body button[data-act="line"]');
  await page.waitForSelector('#auth-body .auth-uid', { timeout: 15000 });
  assert.equal(await page.locator('#auth-body .auth-uid').innerText(), 'line:' + sub);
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
  assert.deepEqual([p1.payK, p1.payAmt], [1, 300]);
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
const pay = async (page, pid, type) => { await page.evaluate(() => switchSection('payment')); await page.click(`.player-card[data-player-id="${pid}"] .pay-btn-big.${type}`); };
// เหลือรอบเปิดรอบเดียว: ถ้ามีสองรอบ แอป (เดิม) จะสลับรอบเองระหว่างที่ยังมี write ค้าง
await seed('payment_sessions/CUR', { ...CUR, status: 'complete', completedAt: new Date() });
await seed('payment_sessions/CUR5', { ...CUR, dateDisplay: 'รอบทดสอบประวัติ', createdAt: new Date(Date.now() - 7200e3), updatedAt: new Date(Date.now() - 60e3),
  players: [{ id: 'p1', name: 'เอ', cash: false, transfer: false }, { id: 'p2', name: 'บี', cash: false, transfer: false }, { id: 'p3', name: 'ซี', cash: true, transfer: false }] });

await check('E5 admin: cash → transfer → delete writes append-only entries; legacy tick shows as legacy', async () => {
  const page = await adminOn('CUR5');
  await pay(page, 'p2', 'cash');
  await until(async () => (await ledgerOf('CUR5')).p_p2_1, 'p_p2_1');
  const first = JSON.stringify(await readDoc('payment_sessions/CUR5/ledger/p_p2_1'));
  await pay(page, 'p2', 'transfer');
  await until(async () => (await ledgerOf('CUR5')).p_p2_2, 'p_p2_2');
  assert.deepEqual(Object.keys(await ledgerOf('CUR5')).sort(), ['p_p2_1', 'p_p2_2', 'r_p2_1']);
  assert.equal(JSON.stringify(await readDoc('payment_sessions/CUR5/ledger/p_p2_1')), first);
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
  assert.equal(dec(await readDoc('members/' + mid)).displayName, 'เอ');
  assert.equal((await fetch(`${FS}/members/${mid}`)).status, 403);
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

await browser.close(); server.close();
process.exit(failed ? 1 : 0);
