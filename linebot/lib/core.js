/**
 * LINE slip bot — core logic (ไม่ผูกกับ platform: ใช้ได้ทั้ง Node 20+ และ browser สำหรับทดสอบ)
 *
 * หน้าที่: รับ webhook จาก LINE → หา QR ในรูปสลิป → ตรวจกับ API ตรวจสลิป
 *          → เพิ่มเอกสารใหม่ใน Firestore `slip_payments/{transRef}`
 *
 * กติกาความปลอดภัยของข้อมูล:
 *   - bot "เพิ่มเอกสารใหม่" ใน slip_payments เท่านั้น ไม่แตะ payment_sessions เลย
 *     (การติ๊ก "โอนแล้ว" ทำที่ payment.html ผ่านทางบันทึกเดิมของแอป)
 *   - ไม่ลบข้อมูล · แก้ได้ field เดียวคือ `note` ของสลิปที่ยังรอจับคู่
 *   - รูปไม่ถูกส่งออกไปไหน: ส่งเฉพาะข้อความใน QR ไปให้ API ตรวจสลิป
 *   - ไม่เก็บเลขบัญชีผู้โอน
 *   - (5.5.0) สรุป/เตือนค้างจ่ายอยู่ใน remind.js: อ่าน payment_sessions อย่างเดียว เขียนได้เฉพาะ slip_reminders
 */
import { getAccessToken } from './gauth.js';

export const SLIP_COLLECTION = 'slip_payments';
const NOTE_WINDOW_MS = 3 * 60 * 1000;   // ข้อความภายใน 3 นาทีหลังส่งสลิป = หมายเหตุของสลิปนั้น
const NOTE_MAX = 200;

/* ───────────────────────── LINE signature ───────────────────────── */

function bytesToBase64(bytes){
  let s = '';
  for(const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** ตรวจ X-Line-Signature = base64(HMAC-SHA256(channelSecret, rawBody)) */
export async function verifyLineSignature(rawBody, signature, channelSecret){
  if(!signature || !channelSecret) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(channelSecret), { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(rawBody)));
  const expected = bytesToBase64(mac);
  if(expected.length !== signature.length) return false;
  let diff = 0;                                   // เทียบแบบเวลาคงที่
  for(let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

/* ───────────────────────── Slip QR (mini-QR) ───────────────────────── */

/** แยก TLV: tag 2 หลัก + ความยาว 2 หลัก + ค่า · คืน null ถ้ารูปแบบไม่ถูก */
export function parseTlv(s){
  const out = {};
  let i = 0;
  if(typeof s !== 'string' || !s) return null;
  while(i < s.length){
    if(i + 4 > s.length) return null;
    const tag = s.slice(i, i + 2);
    const len = Number(s.slice(i + 2, i + 4));
    if(!/^\d{2}$/.test(tag) || !Number.isInteger(len)) return null;
    const val = s.slice(i + 4, i + 4 + len);
    if(val.length !== len) return null;
    out[tag] = val;
    i += 4 + len;
  }
  return out;
}

/** QR บนสลิปธนาคารไทย → { sendingBank, transRef } · ไม่ใช่ QR สลิป → null */
export function parseSlipQr(payload){
  const top = parseTlv((payload || '').trim());
  if(!top || !top['00']) return null;
  const sub = parseTlv(top['00']);
  if(!sub || sub['00'] !== '000001') return null;       // API ID ของ slip verification
  const transRef = sub['02'] || '';
  if(!/^[A-Za-z0-9]{10,40}$/.test(transRef)) return null;
  return { sendingBank: sub['01'] || '', transRef };
}

/* ───────────────────────── Slip verification providers ───────────────────────── */

function toNumber(v){
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

/** SlipOK: วันที่ yyyyMMdd + เวลา HH:mm:ss (เวลาไทย) → ISO */
function slipokTime(d){
  if(d.transTimestamp) return d.transTimestamp;
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(d.transDate || '');
  if(!m || !/^\d{2}:\d{2}:\d{2}$/.test(d.transTime || '')) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${d.transTime}+07:00`;
}

async function verifyWithSlipOk(payload, env, fetchFn){
  const res = await fetchFn(`https://api.slipok.com/api/line/apikey/${env.SLIPOK_BRANCH_ID}`, {
    method: 'POST',
    headers: { 'x-authorization': env.SLIPOK_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ data: payload, log: false }),
  });
  const j = await res.json().catch(() => ({}));
  if(res.ok && j.success && j.data){
    const d = j.data;
    return { ok: true, slip: {
      transRef:        d.transRef || '',
      amount:          toNumber(d.amount),
      senderName:      (d.sender && (d.sender.displayName || d.sender.name)) || '',
      sendingBank:     d.sendingBank || '',
      receiverName:    (d.receiver && (d.receiver.displayName || d.receiver.name)) || '',
      receiverAccount: (d.receiver && ((d.receiver.account && d.receiver.account.value) ||
                                       (d.receiver.proxy && d.receiver.proxy.value))) || '',
      transAt:         slipokTime(d),
    }};
  }
  const code = String(j.code || res.status);
  // 1007/1008/1011 = ไม่ใช่สลิปจริง/QR หมดอายุ · ที่เหลือ = ระบบ/โควตา/ตั้งค่า (ให้แอดมินตรวจเอง)
  const fake = ['1007', '1008', '1011'].includes(code);
  return { ok: false, fake, code, message: j.message || '' };
}

async function verifyWithEasySlip(payload, env, fetchFn){
  const res = await fetchFn(`https://api.easyslip.com/v1/verify?payload=${encodeURIComponent(payload)}`, {
    headers: { authorization: `Bearer ${env.EASYSLIP_API_KEY}` },
  });
  const j = await res.json().catch(() => ({}));
  const d = j.data;
  if((res.ok || j.message === 'duplicate_slip') && d){
    const acct = p => (p && p.account) || {};
    const name = p => (acct(p).name && (acct(p).name.th || acct(p).name.en)) || '';
    const num  = p => (acct(p).bank && acct(p).bank.account) || (acct(p).proxy && acct(p).proxy.account) || '';
    return { ok: true, slip: {
      transRef:        d.transRef || '',
      amount:          toNumber(d.amount && d.amount.amount),
      senderName:      name(d.sender),
      sendingBank:     (d.sender && d.sender.bank && d.sender.bank.id) || '',
      receiverName:    name(d.receiver),
      receiverAccount: num(d.receiver),
      transAt:         d.date || null,
    }};
  }
  const code = String(j.message || res.status);
  return { ok: false, fake: code === 'slip_not_found', code, message: code };
}

const SLIP2GO_OK = ['200000', '200200'];
const SLIP2GO_DEFAULT_BASE = 'https://connect.slip2go.com';   // override ได้ด้วย SLIP2GO_BASE_URL

/** Slip2Go: ส่งเฉพาะข้อความใน QR (ไม่ส่งรูป) · ตัดสินจาก code ใน body ไม่ใช่ HTTP status */
async function verifyWithSlip2Go(payload, env, fetchFn){
  if(!env.SLIP2GO_SECRET)
    return { ok: false, fake: false, code: 'no_config', message: 'SLIP2GO_SECRET missing' };
  const base = String(env.SLIP2GO_BASE_URL || SLIP2GO_DEFAULT_BASE).replace(/\/+$/, '');
  const raw = String(env.SLIP2GO_AUTH_MODE || 'bearer').toLowerCase() === 'raw';
  const res = await fetchFn(`${base}/api/verify-slip/qr-code/info`, {
    method: 'POST',
    headers: { authorization: raw ? env.SLIP2GO_SECRET : `Bearer ${env.SLIP2GO_SECRET}`,
               'content-type': 'application/json' },
    body: JSON.stringify({ payload: { qrCode: payload } }),
    signal: AbortSignal.timeout(12000),
  });
  const j = await res.json().catch(() => ({}));
  const code = (j && j.code !== undefined && j.code !== null) ? String(j.code) : `http_${res.status}`;
  const d = j && j.data;
  const hasData = !!(d && typeof d === 'object' && d.transRef);
  if((SLIP2GO_OK.includes(code) || code === '200501') && hasData){
    return { ok: true, providerDup: code === '200501', slip: slip2goSlip(d) };
  }
  // 200500 = สลิปปลอม → ปฏิเสธ · อื่น ๆ (200404 ยังไม่พบ, 401xxx, 429000, 5xx, ไม่ใช่ JSON) → เก็บเป็น "ยังไม่ตรวจ"
  return { ok: false, fake: code === '200500', code, message: (j && j.message) || '' };
}

function slip2goSlip(d){
  const txt = v => (v && typeof v === 'object') ? (v.th || v.en || '') : (v || '');
  const ra = (d.receiver && d.receiver.account) || {};
  return {
    transRef:        d.transRef || '',
    amount:          toNumber(d.amount),
    senderName:      txt(d.sender && d.sender.account && d.sender.account.name),
    sendingBank:     (d.sender && d.sender.bank && d.sender.bank.id) || '',
    receiverName:    txt(ra.name),
    receiverAccount: (ra.bank && ra.bank.account) || (ra.proxy && ra.proxy.account) || '',
    transAt:         d.dateTime || null,
  };
}

export async function verifySlip(payload, env, fetchFn){
  try{
    const provider = (env.SLIP_PROVIDER || 'slipok').toLowerCase();
    if(provider === 'easyslip') return await verifyWithEasySlip(payload, env, fetchFn);
    if(provider === 'slipok')   return await verifyWithSlipOk(payload, env, fetchFn);
    if(provider === 'slip2go')  return await verifyWithSlip2Go(payload, env, fetchFn);
    return { ok: false, fake: false, code: 'no_provider', message: `unknown SLIP_PROVIDER ${provider}` };
  }catch(e){
    return { ok: false, fake: false, code: 'network', message: String(e && e.message || e) };
  }
}

/** ซ่อนชื่อจริงจากธนาคารเป็น "ชื่อ + ตัวแรกของนามสกุล + ." (เช่น "สมชาย ใ.") · ตัดคำนำหน้า (นาย/นาง/นางสาว/น.ส./Mr ...)
 *  ใช้เมื่อ bot ยังใช้ API key สาธารณะ (ไม่มี GOOGLE_SERVICE_ACCOUNT_JSON) เพราะ Firestore อ่านได้ทุกคน · ชื่อคำเดียว = คงไว้ */
export function maskSenderName(name){
  let t = String(name || '').trim().replace(/^(เด็กชาย|เด็กหญิง|นางสาว|นาย|นาง|น\.ส\.|นส\.|ด\.ช\.|ด\.ญ\.|mr\.?|mrs\.?|ms\.?|miss)\s*/i, '');
  const parts = t.split(/\s+/).filter(Boolean);
  if(parts.length < 2) return parts[0] || '';
  return `${parts[0]} ${Array.from(parts[parts.length - 1])[0]}.`;
}

/** ผู้รับในสลิปตรงกับบัญชีก๊วนไหม · RECEIVER_MATCH = คำที่ต้องพบ คั่นด้วย , (ชื่อ หรือเลขท้ายบัญชี)
 *  คืน true/false · ไม่ได้ตั้งค่า หรือสลิปไม่มีข้อมูลผู้รับให้เทียบ → null (ตรวจไม่ได้) */
export function receiverMatches(slip, receiverMatch){
  const keys = (receiverMatch || '').split(',').map(s => s.trim()).filter(Boolean);
  if(!keys.length) return null;
  const squash = s => (s || '').replace(/\s+/g, '').toLowerCase();
  const name = squash(slip.receiverName);
  const digits = (slip.receiverAccount || '').replace(/\D/g, '');
  let checked = false;
  const hit = keys.some(k => {
    const kd = k.replace(/\D/g, '');
    if(kd && kd.length === k.replace(/[\s-]/g, '').length){                 // เป็นตัวเลขล้วน
      if(digits.length >= kd.length) checked = true;                        // เลขบัญชีถูกปิดจนสั้นกว่าคีย์ = เทียบไม่ได้
      return digits.endsWith(kd);
    }
    if(name) checked = true;
    return name.includes(squash(k));
  });
  return hit ? true : checked ? false : null;
}

/* ───────────────────────── ชื่อ/คีย์ผู้โอน (คัดลอกจาก payment.html — keep in sync) ───────────────────────── */

/** ทำชื่อให้เทียบกันได้: ตัดช่องว่าง/อีโมจิ/เครื่องหมาย + ตัวพิมพ์เล็ก */
export function slipNorm(s){
  return String(s || '').normalize('NFKC').toLowerCase()
    .replace(/[\p{Extended_Pictographic}️‍]/gu, '')
    .replace(/[\s.\-_~*!@#()\[\]{}'"`,:;|\/\\+]+/g, '');
}

/** key ที่ใช้จำผู้โอน: n_ = ชื่อ+ธนาคารในสลิป (แม่นกว่า) · u_ = LINE userId ของคนโพสต์ */
export function slipKeys(s){
  const keys = { n: '', u: '' };
  const n = slipNorm(s.senderName);
  if(n) keys.n = 'n_' + (s.sendingBank || 'x') + '_' + n;
  if(s.lineUserId) keys.u = 'u_' + s.lineUserId;
  return keys;
}

/** [ชื่อเต็ม, คำแรก] ที่ normalize แล้ว — คำแรกช่วย "เดา" เมื่อโพสต์ลงชื่อมีคำต่อท้าย เช่น "ชมพู่ ใจกล้า"
 *  คำแรกใช้เมื่อยาว ≥ 2 ต่างจากชื่อเต็ม และไม่ใช่คำนำหน้า (พี่/น้อง/คุณ ...) · ใช้เป็นข้อเสนอเท่านั้น ห้ามติ๊กอัตโนมัติ
 *  (keep in sync กับ payment.html) */
export function slipNameKeys(name){
  const full = slipNorm(name);
  const first = slipNorm(String(name || '').replace(/^[^\p{L}\p{N}]+/u, '').split(/\s+/)[0]);
  const titles = ['พี่', 'น้อง', 'เจ๊', 'เฮีย', 'ป้า', 'ลุง', 'น้า', 'อา', 'คุณ', 'แม่', 'พ่อ'];
  return [full, titles.includes(first) ? '' : first].filter((k, i, a) => k && k.length >= 2 && a.indexOf(k) === i);
}

/** คนที่จ่ายให้ p (ไม่มี/ไม่ถูกต้อง = จ่ายเอง) · ชั้นเดียว: คนที่ถูกจ่ายให้ไม่เป็นผู้จ่ายของคนอื่น (keep in sync กับ payment.html) */
export function payRoot(players, p){
  const r = p && p.payerId ? players.find(x => x && x.id === p.payerId && !x.payerId) : null;
  return r || p;
}
/** ผู้จ่าย + ทุกคนที่ผู้จ่ายคนนี้จ่ายให้ (ในรอบเดียวกัน) */
export function payGroup(players, root){
  return players.filter(x => x && payRoot(players, x) === root);
}

/* ───────────────────────── ยอดที่ต้องจ่าย (คัดลอกจาก payment.html — keep in sync) ───────────────────────── */

/** วิธีคิดเงินของรอบ (ไม่มี field = หารเท่า แบบเดิม) (keep in sync กับ payment.html) */
export function sessionBilling(s){
  const b = s && s.billing;
  if(b && b.mode === 'buffet' && Number(b.price) > 0) return { mode: 'buffet', price: Math.round(Number(b.price)), hours: Number(b.hours) || 0 };
  return { mode: 'equal' };
}
/** ยอดที่ผู้เล่น p ต้องจ่ายในรอบ s · รอบนี้ทุกคนเท่ากัน · รอบ 2 (คิดตามเกม) เปลี่ยนที่นี่ที่เดียว (keep in sync กับ payment.html) */
export function amountOwed(s, p){
  if(!s || !p) return 0;
  const b = sessionBilling(s);
  if(b.mode === 'buffet') return b.price;
  return Number(s.perPerson) || 0;
}

/* ───────────────────────── Firestore REST ───────────────────────── */

function fsBase(env){
  return `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;
}

function fsValue(v){
  if(v === null || v === undefined) return { nullValue: null };
  if(v instanceof Date) return { timestampValue: v.toISOString() };
  if(typeof v === 'boolean') return { booleanValue: v };
  if(typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  return { stringValue: String(v) };
}

function fsFields(obj){
  const f = {};
  for(const [k, v] of Object.entries(obj)) f[k] = fsValue(v);
  return f;
}

let _fsAuthLogged = false;

/** ทุกการเรียก Firestore ผ่านที่นี่: มี service account → Bearer token · ไม่มี → ?key= (เหมือนเดิมทุกอย่าง) */
export async function fsFetch(env, fetchFn, url, init = {}){
  const tok = await getAccessToken(env, fetchFn, Date.now());
  if(!_fsAuthLogged){ _fsAuthLogged = true; console.log(`[fs] auth=${tok ? 'sa' : 'apikey'}`); }
  if(tok){
    return fetchFn(url, { ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${tok}` } });
  }
  return fetchFn(url + (url.includes('?') ? '&' : '?') + `key=${env.FIREBASE_API_KEY}`, init);
}

/** Firestore REST value → JS */
export function fsDecode(v){
  if(!v || typeof v !== 'object') return null;
  if('stringValue' in v) return v.stringValue;
  if('integerValue' in v) return Number(v.integerValue);
  if('doubleValue' in v) return Number(v.doubleValue);
  if('booleanValue' in v) return v.booleanValue;
  if('nullValue' in v) return null;
  if('timestampValue' in v) return new Date(v.timestampValue);
  if('mapValue' in v){
    const o = {};
    for(const [k, x] of Object.entries(v.mapValue.fields || {})) o[k] = fsDecode(x);
    return o;
  }
  if('arrayValue' in v) return (v.arrayValue.values || []).map(fsDecode);
  return null;
}

function fsDecodeDoc(doc){
  const data = {};
  for(const [k, x] of Object.entries(doc.fields || {})) data[k] = fsDecode(x);
  return { name: doc.name, id: String(doc.name || '').split('/').pop(), data };
}

/** status ของเอกสารสลิป · ยังไม่มี → null */
async function fsSlipStatus(env, fetchFn, path){
  const res = await fsFetch(env, fetchFn, `${fsBase(env)}/${path}?mask.fieldPaths=status`);
  if(res.status === 404) return null;
  if(!res.ok) throw new Error(`firestore get ${res.status}`);
  const doc = await res.json().catch(() => ({}));
  return fsDecode(doc.fields && doc.fields.status) || '';
}

/** อ่านเอกสารเดียว · ไม่มี → null */
export async function fsGet(env, fetchFn, path){
  const res = await fsFetch(env, fetchFn, `${fsBase(env)}/${path}`);
  if(res.status === 404) return null;
  if(!res.ok) throw new Error(`firestore get ${res.status}`);
  return fsDecodeDoc(await res.json());
}

/** สร้างเอกสารใหม่เท่านั้น — มีอยู่แล้วคืน 'exists' (ไม่เขียนทับ) */
export async function fsCreate(env, fetchFn, collection, id, data){
  const res = await fsFetch(env, fetchFn,
    `${fsBase(env)}/${collection}?documentId=${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fields: fsFields(data) }),
    });
  if(res.status === 409) return 'exists';
  if(!res.ok) throw new Error(`firestore create ${res.status}`);
  return 'created';
}

/** แก้เฉพาะ field ที่ระบุ (updateMask) ของเอกสารที่มีอยู่แล้ว · docName = "projects/.../documents/..." */
export async function fsPatch(env, fetchFn, docName, data, fieldPaths){
  const mask = fieldPaths.map(f => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&');
  const res = await fsFetch(env, fetchFn,
    `https://firestore.googleapis.com/v1/${docName}?${mask}&currentDocument.exists=true`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fields: fsFields(data) }),
    });
  if(!res.ok) throw new Error(`firestore patch ${res.status}`);
}

/** runQuery → [{name,id,data}] (data ถอดรหัสแล้ว) */
export async function fsRunQuery(env, fetchFn, structuredQuery){
  const res = await fsFetch(env, fetchFn, `${fsBase(env)}:runQuery`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ structuredQuery }),
  });
  if(!res.ok) throw new Error(`firestore query ${res.status}`);
  const rows = await res.json();
  return rows.filter(r => r.document).map(r => fsDecodeDoc(r.document));
}

/** สลิปที่ยังรอจับคู่ของ user คนนี้ (ล่าสุด ภายในช่วงเวลา note) */
async function fsFindRecentNewSlip(env, fetchFn, lineUserId, now){
  const eq = (field, value) => ({ fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } } });
  const rows = await fsRunQuery(env, fetchFn, {
    from: [{ collectionId: SLIP_COLLECTION }],
    where: { compositeFilter: { op: 'AND', filters: [eq('lineUserId', lineUserId), eq('status', 'new')] } },
    limit: 20,
  });
  let best = null;
  for(const r of rows){
    const t = r.data.receivedAt instanceof Date ? r.data.receivedAt.getTime() : NaN;
    if(!Number.isFinite(t) || now - t > NOTE_WINDOW_MS || now < t) continue;
    if(!best || t > best.t) best = { t, name: r.name, note: r.data.note || '' };
  }
  return best;
}

async function fsSetNote(env, fetchFn, docName, note){
  await fsPatch(env, fetchFn, docName, { note }, ['note']);
}

/* ───────────────────────── LINE API ───────────────────────── */

async function lineGetImage(env, fetchFn, messageId){
  const res = await fetchFn(`https://api-data.line.me/v2/bot/message/${messageId}/content`, {
    headers: { authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` },
  });
  if(!res.ok) throw new Error(`line content ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function lineDisplayName(env, fetchFn, source){
  try{
    if(!source.userId) return '';
    const url = source.groupId
      ? `https://api.line.me/v2/bot/group/${source.groupId}/member/${source.userId}`
      : `https://api.line.me/v2/bot/profile/${source.userId}`;
    const res = await fetchFn(url, { headers: { authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` } });
    if(!res.ok) return '';
    return (await res.json()).displayName || '';
  }catch(e){ return ''; }
}

/** push ข้อความ (นับโควตาข้อความของ OA · push เข้ากลุ่ม = นับตามจำนวนสมาชิก) */
export async function linePush(env, fetchFn, to, text){
  const res = await fetchFn('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ to, messages: [{ type: 'text', text }] }),
  });
  if(!res.ok) throw new Error(`line push ${res.status}`);
}

/** โควตาที่เหลือของเดือนนี้ · ไม่จำกัด → Infinity · อ่านไม่ได้ → null */
export async function lineQuotaLeft(env, fetchFn){
  try{
    const h = { authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` };
    const q = await fetchFn('https://api.line.me/v2/bot/message/quota', { headers: h });
    if(!q.ok) return null;
    const qj = await q.json();
    if(qj.type === 'none') return Infinity;
    if(qj.type !== 'limited' || !Number.isFinite(qj.value)) return null;
    const c = await fetchFn('https://api.line.me/v2/bot/message/quota/consumption', { headers: h });
    if(!c.ok) return null;
    const cj = await c.json();
    if(!Number.isFinite(cj.totalUsage)) return null;
    return qj.value - cj.totalUsage;
  }catch(e){ return null; }
}

/** จำนวนสมาชิกในกลุ่ม · อ่านไม่ได้ → null */
export async function lineGroupCount(env, fetchFn, groupId){
  try{
    const res = await fetchFn(`https://api.line.me/v2/bot/group/${groupId}/members/count`,
      { headers: { authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` } });
    if(!res.ok) return null;
    const j = await res.json();
    return Number.isFinite(j.count) ? j.count : null;
  }catch(e){ return null; }
}

async function lineReply(env, fetchFn, replyToken, text){
  if(!replyToken || !text) return;
  try{
    await fetchFn('https://api.line.me/v2/bot/message/reply', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ replyToken, messages: [{ type: 'text', text }] }),
    });
  }catch(e){ console.error('[reply] failed', e); }
}

/* ───────────────────────── Event handling ───────────────────────── */

function fmtAmount(n){
  return n === null ? '?' : n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

/** REPLY_MODE: all (ค่าเริ่มต้น) = ตอบทุกสลิป · problems = ตอบเฉพาะที่มีปัญหา · off = ไม่ตอบเลย */
function shouldReply(env, isProblem){
  const mode = (env.REPLY_MODE || 'all').toLowerCase();
  return mode === 'all' || (mode === 'problems' && isProblem);
}

function inAllowedGroup(env, source){
  if(!source || source.type !== 'group') return false;
  return !!env.LINE_GROUP_ID && source.groupId === env.LINE_GROUP_ID;   // ไม่ตั้ง LINE_GROUP_ID = ไม่รับสลิปจากกลุ่มไหนเลย (กันคนเอา OA ไปใส่กลุ่มตัวเอง)
}

/** มีรอบที่แอดมินกด "เริ่มเก็บเงิน" ค้างอยู่ไหม (payment_sessions.collect == 'on')
 *  'on' | 'off' | 'unknown' (ไม่มี service account / อ่านไม่ได้ → ทำแบบเดิม ไม่ทิ้งสลิปเงียบ ๆ) */
export async function collectState(env, fetchFn){
  if(!env.GOOGLE_SERVICE_ACCOUNT_JSON){ console.warn('[collect] unknown (no service account)'); return 'unknown'; }
  try{
    const rows = await fsRunQuery(env, fetchFn, {
      from: [{ collectionId: 'payment_sessions' }],
      where: { fieldFilter: { field: { fieldPath: 'collect' }, op: 'EQUAL', value: { stringValue: 'on' } } },
      limit: 1,
    });
    return rows.length ? 'on' : 'off';
  }catch(e){ console.warn('[collect] unknown', e && e.message); return 'unknown'; }
}

async function handleImage(event, env, deps){
  const { fetchFn, decodeQr, now } = deps;
  const msg = event.message;
  if(msg.contentProvider && msg.contentProvider.type !== 'line') return 'skip:external';

  const collect = await collectState(env, fetchFn);
  if(collect === 'off') return 'skip:not-collecting';     // ปิดรอบ/ยังไม่เริ่ม: ไม่ดาวน์โหลดรูป ไม่ตรวจ ไม่เก็บ ไม่ตอบ

  const bytes = await lineGetImage(env, fetchFn, msg.id);
  const payload = decodeQr(bytes);
  if(!payload) return 'skip:no-qr';                       // รูปทั่วไป → เงียบ ไม่ส่งออกไปไหน
  const qr = parseSlipQr(payload);
  if(!qr) return 'skip:not-slip-qr';

  const path = `${SLIP_COLLECTION}/${qr.transRef}`;
  const prior = await fsSlipStatus(env, fetchFn, path);
  if(prior !== null){
    if(prior !== 'other_receiver' && shouldReply(env, true)) await lineReply(env, fetchFn, event.replyToken, '⚠️ สลิปนี้เคยส่งมาแล้ว (ไม่นับซ้ำ)');
    return 'duplicate';
  }

  const v = await verifySlip(payload, env, fetchFn);
  if(!v.ok && v.fake){
    if(shouldReply(env, true)) await lineReply(env, fetchFn, event.replyToken,
      '❌ ตรวจสลิปนี้กับธนาคารไม่ผ่าน กรุณาส่งสลิปใหม่ หรือแจ้งแอดมิน');
    return `rejected:${v.code}`;
  }

  const slip = v.ok ? v.slip : null;
  const receiverOk = slip ? receiverMatches(slip, env.RECEIVER_MATCH) : null;
  const other = collect === 'on' && receiverOk === false;   // โอนเข้าบัญชีอื่น: เก็บให้แอดมินดูเอง (พับไว้) · ไม่ตอบ
  const lineName = await lineDisplayName(env, fetchFn, event.source);
  const transAt = slip && slip.transAt && Number.isFinite(Date.parse(slip.transAt)) ? new Date(slip.transAt) : null;

  // Firestore ยังอ่านได้สาธารณะจนกว่า bot จะใช้ service account + publish rules → ไม่เก็บชื่อเต็มจากธนาคารในโหมด API key
  // ชื่อเต็มเก็บได้เมื่อ bot ใช้ service account และ publish rules แล้ว (เจ้าของลบ SLIP_MASK_NAMES หลัง rules ขึ้น)
  const maskNames = !env.GOOGLE_SERVICE_ACCOUNT_JSON || env.SLIP_MASK_NAMES === '1';
  const senderName = slip ? (maskNames ? maskSenderName(slip.senderName) : slip.senderName) : '';
  const created = await fsCreate(env, fetchFn, SLIP_COLLECTION, qr.transRef, {
    transRef:    qr.transRef,
    sendingBank: (slip && slip.sendingBank) || qr.sendingBank,
    amount:      slip ? slip.amount : null,
    senderName,
    verified:    !!slip,
    verifyError: slip ? '' : v.code,
    providerDup: !!(v.ok && v.providerDup),
    receiverOk,
    transAt,
    lineUserId:  event.source.userId || '',
    lineName,
    groupId:     event.source.groupId || '',
    messageId:   msg.id,
    receivedAt:  new Date(now),
    status:      other ? 'other_receiver' : 'new',
    note:        '',
  });
  if(created === 'exists'){
    if(!other && shouldReply(env, true)) await lineReply(env, fetchFn, event.replyToken, '⚠️ สลิปนี้เคยส่งมาแล้ว (ไม่นับซ้ำ)');
    return 'duplicate';
  }

  if(other){
    console.log('[collect] other-receiver', qr.transRef);
    return 'stored-other-receiver';
  }

  if(!slip){
    if(shouldReply(env, true)) await lineReply(env, fetchFn, event.replyToken,
      v.code === '200404'
        ? '🧾 รับสลิปแล้ว ธนาคารยังไม่ยืนยันรายการ (บางธนาคารช้าไม่กี่นาที) แอดมินจะตรวจให้'
        : '🧾 รับสลิปแล้ว แต่ยังตรวจยอดอัตโนมัติไม่ได้ แอดมินจะตรวจให้');
    return `stored-unverified:${v.code}`;
  }
  if(receiverOk === false){
    if(shouldReply(env, true)) await lineReply(env, fetchFn, event.replyToken,
      `⚠️ สลิป ${fmtAmount(slip.amount)} บาท ไม่ได้โอนเข้าบัญชีก๊วน รอแอดมินตรวจ`);
    return 'stored-wrong-receiver';
  }
  if(shouldReply(env, false)) await lineReply(env, fetchFn, event.replyToken,
    `✅ รับสลิป ${fmtAmount(slip.amount)} บาท`);   // ไม่ใส่ชื่อผู้โอนจากธนาคารในข้อความกลุ่ม
  return 'stored';
}

/** ข้อความที่พิมพ์ตามหลังสลิป (เช่น "ของจิ๊บกับบอย") → เก็บเป็นหมายเหตุให้แอดมินเห็น */
async function handleText(event, env, deps){
  const { fetchFn, now } = deps;
  const text = (event.message.text || '').trim();
  if(!text || !event.source.userId) return 'skip:empty';
  const recent = await fsFindRecentNewSlip(env, fetchFn, event.source.userId, now);
  if(!recent) return 'skip:no-recent-slip';               // ข้อความคุยทั่วไป → ไม่เก็บ
  const note = (recent.note ? recent.note + ' / ' : '') + text;
  await fsSetNote(env, fetchFn, recent.name, note.slice(0, NOTE_MAX));
  return 'note';
}

async function handleEvent(event, env, deps){
  if(event.type === 'join' && event.source && event.source.type === 'group'){
    // ช่วยตอนตั้งค่า: บอก Group ID ครั้งแรกที่เชิญ bot เข้ากลุ่ม (เฉพาะตอนยังไม่ได้ล็อกกลุ่ม)
    if(!env.LINE_GROUP_ID){
      await lineReply(env, deps.fetchFn, event.replyToken,
        `🏸 bot ตรวจสลิปพร้อมใช้งาน\nGroup ID ของกลุ่มนี้:\n${event.source.groupId}\n(นำไปใส่ค่า LINE_GROUP_ID เพื่อล็อกให้ทำงานเฉพาะกลุ่มนี้)`);
    }
    return 'join';
  }
  if(event.type !== 'message' || !inAllowedGroup(env, event.source)) return 'skip';
  if(event.message.type === 'image') return handleImage(event, env, deps);
  if(event.message.type === 'text')  return handleText(event, env, deps);
  return 'skip';
}

/**
 * จุดเข้าเดียวของ webhook
 * @param {{rawBody:string, signature:string}} req
 * @param {object} env   ค่าตั้ง (ดู README)
 * @param {{fetchFn:Function, decodeQr:(bytes:Uint8Array)=>string|null, now?:number}} deps
 * @returns {{status:number, results:string[]}}
 */
export async function handleWebhook(req, env, deps){
  if(!(await verifyLineSignature(req.rawBody, req.signature, env.LINE_CHANNEL_SECRET))){
    return { status: 401, results: ['bad-signature'] };
  }
  let body;
  try{ body = JSON.parse(req.rawBody); }catch(e){ return { status: 400, results: ['bad-json'] }; }
  const d = { ...deps, now: deps.now || Date.now() };
  const results = [];
  for(const event of (body.events || [])){
    try{ results.push(await handleEvent(event, env, d)); }
    catch(e){
      const msg = String(e && e.message || e);
      console.error('[event] failed', e);
      results.push('error:' + msg);
      if(/^firestore .* (401|403)$/.test(msg)){          // rules ปิดไม่ให้ bot เขียน (ยังไม่ได้ใช้ service account?) → บอกสมาชิก ไม่ปล่อยเงียบ
        console.error('[fs] DENIED — ตรวจ GOOGLE_SERVICE_ACCOUNT_JSON / rules (log ควรขึ้น [fs] auth=sa)');
        if(event.message && event.message.type === 'image' && shouldReply(env, true))
          await lineReply(env, d.fetchFn, event.replyToken, '🧾 ระบบบันทึกสลิปขัดข้อง แอดมินจะตรวจให้');
      }
    }
  }
  // ตอบ 200 เสมอเมื่อลายเซ็นถูก — LINE ไม่ต้องส่งซ้ำ (กันสลิปเดิมถูกประมวลผลวน)
  return { status: 200, results };
}
