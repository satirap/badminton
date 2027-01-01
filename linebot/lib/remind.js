/**
 * เตือนค้างจ่าย (5.5.0)
 * เรียกจาก GitHub Actions → POST /api/remind (ทุก 30 นาที) · ทุกขั้นเป็น idempotent
 * กติกา:
 *   - เตือนเฉพาะรอบที่ collect == 'on' (แอดมินกด "เริ่มเก็บเงิน" และยังไม่กด "ปิดรอบ")
 *   - อ่าน payment_sessions / slip_payments / slip_aliases อย่างเดียว · เขียนได้เฉพาะ slip_reminders
 *   - response (ที่ไปโผล่ใน log ของ GitHub Actions ซึ่งเป็น public) มี "จำนวน" เท่านั้น ห้ามมีชื่อ/ยอดเงินรายคน
 *   - ชื่อไปได้เฉพาะ LINE และ log ของ Vercel (private)
 *   - ส่งแบบ at-most-once: จอง slip_reminders/{sessionId}_{stage} ก่อนส่ง · ส่งไม่สำเร็จไม่ลองซ้ำ (กันสแปม)
 * เวลาทั้งหมด Asia/Bangkok (+07:00 ไม่มี DST)
 */
import {
  fsRunQuery, fsGet, fsCreate, fsPatch, slipKeys, slipNorm, payRoot, amountOwed,
  linePush, lineQuotaLeft, lineGroupCount, SLIP_COLLECTION,
} from './core.js';

export const REMIND_COLLECTION = 'slip_reminders';
const ALL_STAGES = ['g1', 'g2', 'admin'];

/* ───────────── config ───────────── */

function hhmm(env, name, def){
  const v = env[name];
  if(v === undefined || v === null || v === '') return def;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v).trim());
  if(m && +m[1] <= 23 && +m[2] <= 59) return `${m[1].padStart(2, '0')}:${m[2]}`;
  console.warn(`[remind] ${name} ไม่ถูกต้อง ใช้ค่าเริ่มต้น ${def}`);
  return def;
}

function posInt(env, name, def){
  const v = env[name];
  if(v === undefined || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : def;
}

export function remindConfig(env){
  const stagesRaw = env.REMIND_STAGES === undefined || env.REMIND_STAGES === ''
    ? 'g1,admin' : String(env.REMIND_STAGES);
  const stages = new Set(stagesRaw.split(',').map(x => x.trim().toLowerCase()).filter(x => ALL_STAGES.includes(x)));
  const morningAt = hhmm(env, 'REMIND_MORNING_AT', '09:00');
  let adminAt = hhmm(env, 'REMIND_ADMIN_AT', '12:00');
  if(adminAt < morningAt) adminAt = morningAt;          // admin ต้องไม่มาก่อน g2
  return {
    playEnd: hhmm(env, 'REMIND_DEFAULT_END', '22:00'),
    afterMin: posInt(env, 'REMIND_AFTER_MIN', 120),
    morningAt, adminAt,
    lateMaxMin: posInt(env, 'REMIND_LATE_MAX_MIN', 360),
    lookbackDays: posInt(env, 'REMIND_LOOKBACK_DAYS', 3),
    stages,
    dryRun: env.REMIND_DRY_RUN === '1',
    groupId: env.LINE_GROUP_ID || '',
    adminUserId: env.ADMIN_LINE_USER_ID || '',
  };
}

/* ───────────── pure helpers ───────────── */

export const bkkMs = (iso, time, addDays = 0) => Date.parse(`${iso}T${time}:00+07:00`) + addDays * 864e5;
export const bkkToday = now => new Date(now + 7 * 3600e3).toISOString().slice(0, 10);

const validTime = t => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);

/** ถ้าเวลา ms ตกในช่วงเงียบ 22:00-08:00 (Bangkok) → เลื่อนเป็น 08:00 ถัดไป */
function outOfQuiet(ms){
  const min = (((ms + 7 * 3600e3) % 864e5) + 864e5) % 864e5 / 60000;
  if(min >= 22 * 60) return ms + (24 * 60 - min + 8 * 60) * 60000;
  if(min < 8 * 60) return ms + (8 * 60 - min) * 60000;
  return ms;
}

/** ช่วงเงียบ: ข้อความเข้ากลุ่มทุกครั้ง (g1/g2) ไม่ตกใน 22:00-08:00 ไม่ว่าโพสต์จะมีเวลาเลิกหรือไม่ → เลื่อนเป็น 08:00 */
export const inQuiet = ms => outOfQuiet(ms) !== ms;

/** ถ้าช่วงหน้าต่างส่ง [start, start+len) คร่อมช่วงเงียบ 22:00-08:00 → ต่อหน้าต่างออกไปเท่าช่วงเงียบ (ไม่ให้ g1 ที่ครบ 21:58 หลุดเพราะถูกกันไว้ตอน 22:07) */
function quietOverlapMs(start, len){
  const min = (((start + 7 * 3600e3) % 864e5) + 864e5) % 864e5 / 60000;
  const toQuiet = (22 * 60 - min) * 60000;                 // start อยู่นอกช่วงเงียบเสมอสำหรับ g1/g2
  return toQuiet >= 0 && toQuiet < len ? 10 * 3600e3 : 0;
}

/** เวลาครบกำหนดของแต่ละขั้น (ms) · g1/g2 เข้ากลุ่ม → เลื่อนพ้นช่วงเงียบเสมอ (admin = ข้อความส่วนตัวถึงเจ้าของ ไม่เลื่อน) */
export function stageDue(session, cfg){
  const end = validTime(session.playEnd) ? session.playEnd : cfg.playEnd;
  const over = validTime(session.playStart) && end < session.playStart ? 1 : 0;   // เล่นข้ามเที่ยงคืน
  const g1 = outOfQuiet(bkkMs(session.date, end, over) + cfg.afterMin * 60000);
  const g2 = outOfQuiet(bkkMs(session.date, cfg.morningAt, 1));
  const admin = Math.max(bkkMs(session.date, cfg.adminAt, 1), g2);
  return { g1, g2, admin };
}

export function unpaidPlayers(s){
  return (s.players || []).filter(p => p && String(p.name || '').trim() && !p.cash && !p.transfer);
}

/** คนค้างจ่ายจัดเป็นกลุ่มตามผู้รับผิดชอบ (payerId ชั้นเดียว) · ผู้จ่ายที่จ่ายของตัวเองแล้วแต่เพื่อนยังค้าง ก็ยังเป็นผู้ถูกเตือน
 *  → [{payer, payerPaid, names:[ชื่อคนค้างในกลุ่ม], count, amount}] · เอกสารเก่าไม่มี payerId = หนึ่งกลุ่มต่อหนึ่งคน */
export function reminderGroups(s){
  return groupsRaw(s).map(g => shapeGroup(s, g));
}

function groupsRaw(s){
  const ps = s.players || [], map = new Map();
  for(const p of unpaidPlayers(s)){
    const root = payRoot(ps, p);
    if(!map.has(root)) map.set(root, []);
    map.get(root).push(p);
  }
  return [...map].map(([root, list]) => ({ root, list }));
}

function shapeGroup(s, { root, list }){
  const names = list.map(p => String(p.name).trim());
  return {
    payer: String(root.name || '').trim() || names[0], payerPaid: !!(root.cash || root.transfer),
    names, friends: list.filter(p => p !== root).map(p => String(p.name).trim()),   // แยกตามตัวบุคคล ไม่ใช่ตามชื่อ (ชื่อซ้ำได้)
    count: names.length, amount: list.reduce((t, p) => t + amountOwed(s, p), 0),    // amount = ยอดที่ยังค้างจริง (ผู้จ่ายที่จ่ายแล้วไม่นับ)
  };
}

/** ยอดเดียวกันของคนค้างทุกคน → ยอดนั้น · ไม่เท่ากัน → null */
function uniformOwed(s){
  const all = unpaidPlayers(s).map(p => amountOwed(s, p));
  return all.length && all.every(x => x === all[0]) ? all[0] : null;
}

/** 1 วัน = 1 เอกสาร: เอาอันที่มีผู้เล่นมากสุด (เท่ากัน → updatedAt ล่าสุด) · ทิ้งอันที่ไม่มีผู้เล่น
 *  docs = [{id, data}] (data ถอดรหัสแล้ว) */
export function pickSessions(docs){
  const best = new Map(), count = new Map();
  const t = d => (d.updatedAt instanceof Date ? d.updatedAt.getTime() : 0);
  for(const { id, data } of docs){
    const n = Array.isArray(data.players) ? data.players.length : 0;
    if(!n || !data.date) continue;
    count.set(data.date, (count.get(data.date) || 0) + 1);
    const cur = best.get(data.date);
    if(!cur || n > cur.n || (n === cur.n && t(data) > t(cur.data))) best.set(data.date, { id, data, n });
  }
  return [...best.values()].map(({ id, data }) => ({
    id, date: data.date, dateDisplay: data.dateDisplay || data.date,
    perPerson: Number(data.perPerson) || 0, billing: data.billing || null,
    players: data.players, playStart: data.playStart || '', playEnd: data.playEnd || '',
    multi: count.get(data.date) > 1,          // วันเดียวมีหลายเอกสาร → ไม่เดาว่าอันไหนจริง: ส่งเฉพาะเจ้าของ
  })).sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** ชื่อ (normalize แล้ว) ของคนที่เพิ่งส่งสลิปที่แอดมินยังไม่ได้จัดการ → ไม่ต้องตามซ้ำ
 *  slips = data ของสลิป status 'new' · aliasDocs = Map(key → [ชื่อที่เคยจับคู่]) */
export function pendingNames(slips, aliasDocs){
  const out = new Set();
  for(const s of slips){
    const k = slipKeys(s);
    const byName = k.n && aliasDocs.get(k.n);
    const names = (byName && byName.length ? byName : (k.u && aliasDocs.get(k.u))) || [];
    for(const n of names){ const k = slipNorm(n); if(k) out.add(k); }   // ชื่อเต็มเท่านั้น (ไม่ใช้คำแรก/คำนำหน้า)
    const ln = slipNorm(s.lineName);
    if(ln) out.add(ln);
  }
  return out;
}

/** สลิปรอตรวจแต่ละใบ → {ชื่อที่เคยจับคู่, memberId ที่เคยจับคู่, ชื่อ LINE} (กันคนชื่อซ้ำถูกข้ามแทนกัน) */
export function pendingMatchers(slips, aliasDocs, aliasIds){
  return slips.map(s => {
    const k = slipKeys(s);
    const key = (k.n && (aliasDocs.get(k.n) || []).length) ? k.n : k.u;
    return { names: new Set((aliasDocs.get(key) || []).map(slipNorm).filter(Boolean)),
             ids: new Set((aliasIds && aliasIds.get(key)) || []), line: slipNorm(s.lineName) };
  });
}
export function personPending(p, matchers){
  const n = slipNorm(p && p.name), id = p && p.memberId;
  return matchers.some(m => (id && m.ids.has(id)) || (n && m.line === n)
    || (n && m.names.has(n) && !(id && m.ids.size && !m.ids.has(id))));
}

export function planReminders({ sessions, pending, matchers, now, cfg }){
  const items = [];
  for(const s of sessions){
    const due = stageDue(s, cfg);
    // กลุ่มที่มีใครสักคน (หรือผู้จ่าย) ส่งสลิปรอแอดมินอยู่ → ไม่ตามทั้งกลุ่ม
    const groups = matchers
      ? groupsRaw(s).filter(g => ![g.root, ...g.list].some(p => personPending(p, matchers))).map(g => shapeGroup(s, g))
      : reminderGroups(s).filter(g => ![g.payer, ...g.names].some(n => pending.has(slipNorm(n))));
    if(!groups.length) continue;
    const count = groups.reduce((t, g) => t + g.count, 0);
    for(const stage of ALL_STAGES){
      if(!cfg.stages.has(stage)) continue;
      const target = stage === 'admin' ? cfg.adminUserId : cfg.groupId;
      if(!target) continue;
      if(s.multi && stage !== 'admin') continue;
      const isGroup = stage !== 'admin';
      if(isGroup && inQuiet(now)) continue;                    // ไม่ push เข้ากลุ่ม 22:00-08:00 เด็ดขาด (รอบถัดไปหลัง 08:00 ส่งแทน)
      const end = due[stage] + cfg.lateMaxMin * 60000 + (isGroup ? quietOverlapMs(due[stage], cfg.lateMaxMin * 60000) : 0);
      if(!(due[stage] <= now && now < end)) continue;
      items.push({ sessionId: s.id, date: s.date, dateDisplay: s.dateDisplay, stage, per: uniformOwed(s) ?? 0, groups, count });
    }
  }
  return items;
}

const CAP = 30;
/** ต่อกลุ่ม (ระบุชัดว่า "ค้าง" เท่าไหร่ · ยอดนับเฉพาะคนที่ยังไม่จ่าย):
 *  คนเดียว "• ชมพู่" · ผู้จ่ายค้าง + เพื่อน "• ชมพู่ + เอ, บี ค้างรวม 360 บาท" · ผู้จ่ายจ่ายส่วนตัวแล้ว "• เอ, บี (ชมพู่ดูแล) ค้าง 240 บาท"
 *  (ในกลุ่ม LINE แสดงชื่อเพื่อนด้วย ตามที่เจ้าของเลือก) */
function groupLine(g){
  if(!g.friends.length) return `• ${g.payer}`;
  const amt = g.amount > 0 ? `${g.amount} บาท` : '';
  return g.payerPaid ? `• ${g.friends.join(', ')} (${g.payer}ดูแล)${amt ? ` ค้าง ${amt}` : ''}`
                     : `• ${g.payer} + ${g.friends.join(', ')}${amt ? ` ค้างรวม ${amt}` : ''}`;
}
const shownGroups = item => item.groups.slice(0, CAP);
const more = item => {
  const hidden = item.groups.slice(CAP).reduce((t, g) => t + g.count, 0);
  return hidden ? `\n…และอีก ${hidden} คน` : '';
};

export function groupText(item){
  const lines = shownGroups(item).map(groupLine).join('\n');
  if(item.stage === 'g2'){
    return `☀️ อรุณสวัสดิ์ เตือนค่าตีรอบ ${item.dateDisplay} อีกครั้งนะ\nยังไม่พบยอดของ:\n${lines}${more(item)}\n` +
      `${item.per > 0 ? `คนละ ${item.per} บาท ` : ''}ส่งสลิปในกลุ่มได้เลย ขอบคุณมาก 🙏`;
  }
  return `🏸 ขอบคุณที่มาตีรอบ ${item.dateDisplay} นะ\nยังไม่พบยอดโอนของ:\n${lines}${more(item)}\n` +
    `${item.per > 0 ? `ค่าตีคนละ ${item.per} บาท โอนแล้วส่งสลิปในกลุ่มได้เลย 🙏` : 'โอนแล้วส่งสลิปในกลุ่มได้เลย 🙏'}\n(จ่ายสด/ส่งสลิปแล้ว ไม่ต้องทำอะไรเพิ่ม · ถ้าจ่ายแล้ว ขออภัยนะ แจ้งแอดมินได้เลย 🙏)`;
}

/** ข้อความส่วนตัวถึงเจ้าของ: รายชื่อเต็มทุกกลุ่ม + ยอดรวม */
export function adminText(item, pendingSlipCount, forwardText){
  const lines = shownGroups(item).map(g => `${g.payer}: ${g.names.join(', ')}${g.amount > 0 ? ` = ${g.amount} บาท` : ''}`).join('\n');
  let t = `📋 ค้างจ่ายรอบ ${item.dateDisplay}\n${item.count} คน\n${lines}${more(item)}`;
  const total = item.groups.reduce((a, g) => a + g.amount, 0);
  if(total > 0) t += `\nรวม ${total} บาท`;
  t += `\nสลิปรอตรวจในแอป ${pendingSlipCount} ใบ`;
  if(forwardText) t += `\n\nโควตา LINE ไม่พอส่งในกลุ่ม — คัดลอกข้อความนี้ไปส่งเอง:\n${forwardText}`;
  return t;
}

/* ───────────── run ───────────── */

export async function runReminders(env, deps){
  const { fetchFn } = deps;
  const now = deps.now || Date.now();
  const cfg = remindConfig(env);
  if(deps.dry) cfg.dryRun = true;

  const since = bkkToday(now - cfg.lookbackDays * 864e5);
  const sessDocs = await fsRunQuery(env, fetchFn, {
    from: [{ collectionId: 'payment_sessions' }],
    where: { fieldFilter: { field: { fieldPath: 'date' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: since } } },
    limit: 50,
  });
  // เตือนเฉพาะรอบที่ยังเก็บเงินอยู่ (collect 'on') · ยังไม่เริ่ม/ปิดรอบแล้ว = ไม่ตาม
  const sessions = pickSessions(sessDocs.filter(d => d.data.collect === 'on').map(d => ({ id: d.id, data: d.data })));

  const slipDocs = await fsRunQuery(env, fetchFn, {
    from: [{ collectionId: SLIP_COLLECTION }],
    where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'new' } } },
    limit: 100,
  });
  const slips = slipDocs.map(d => d.data);
  const aliasDocs = new Map(), aliasIds = new Map();
  for(const s of slips){
    const k = slipKeys(s);
    for(const key of [k.n, k.u].filter(Boolean)){
      if(aliasDocs.has(key)) continue;
      const doc = await fsGet(env, fetchFn, `slip_aliases/${encodeURIComponent(key)}`);
      aliasDocs.set(key, doc && Array.isArray(doc.data.names) ? doc.data.names : []);
      aliasIds.set(key, doc && Array.isArray(doc.data.memberIds) ? doc.data.memberIds : []);
    }
  }

  const items = planReminders({ sessions, matchers: pendingMatchers(slips, aliasDocs, aliasIds), now, cfg });
  const sent = [];
  let quota;                                              // undefined = ยังไม่ถาม
  for(const item of items){
    const row = result => ({ stage: item.stage, date: item.date, count: item.count, result });
    if(cfg.dryRun){
      console.log('[remind:dry]', item.stage, item.date, item.groups.map(groupLine).join(' | '));   // ชื่อ: Vercel log เท่านั้น
      sent.push(row('dry'));
      continue;
    }
    const docId = `${item.date}_${item.stage}`;          // 1 วัน = 1 ครั้งต่อขั้น ไม่ว่าเอกสารรอบจะเปลี่ยน
    let claim;
    try{
      claim = await fsCreate(env, fetchFn, REMIND_COLLECTION, docId, {
        sessionId: item.sessionId, stage: item.stage, date: item.date,
        count: item.count, createdAt: new Date(now), result: 'claimed',
      });
    }catch(e){ sent.push(row('error:claim')); continue; }
    if(claim === 'exists'){ sent.push(row('exists')); continue; }

    let result = 'sent';
    const toAdmin = async () => {
      await linePush(env, fetchFn, cfg.adminUserId, adminText(item, slips.length, groupText(item)));
      return 'fallback-admin';
    };
    try{
      if(item.stage === 'admin'){
        await linePush(env, fetchFn, cfg.adminUserId, adminText(item, slips.length));
      }else{
        if(quota === undefined){
          quota = { left: await lineQuotaLeft(env, fetchFn), count: await lineGroupCount(env, fetchFn, cfg.groupId) };
        }
        if(quota.left !== null && quota.count !== null && quota.left < quota.count){
          result = cfg.adminUserId ? await toAdmin() : 'skipped-quota';
        }else{
          try{
            await linePush(env, fetchFn, cfg.groupId, groupText(item));
            if(quota.left !== null && quota.count !== null) quota.left -= quota.count;   // นับที่ใช้ไปในรอบนี้
          }catch(e){
            if(/ 429$/.test(String(e && e.message)) && cfg.adminUserId) result = await toAdmin();   // โควตาเต็ม → ส่งให้เจ้าของไปโพสต์เอง
            else throw e;
          }
        }
      }
    }catch(e){
      result = `error:${String(e && e.message || e).replace(/\D+/g, ' ').trim() || 'push'}`;
    }
    try{
      await fsPatch(env, fetchFn,
        `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${REMIND_COLLECTION}/${docId}`,
        { result, sentAt: new Date(now) }, ['result', 'sentAt']);
    }catch(e){ console.error('[remind] patch failed', e && e.message); }
    sent.push(row(result));
  }
  return { checked: sessions.length, due: items.length, sent, dryRun: cfg.dryRun };
}

/** เทียบ SHA-256 ของสองค่า (ยาวคงที่ 32 ไบต์ ไม่รั่วความยาว) แบบเวลาคงที่ */
async function safeEqual(a, b){
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([a, b].map(async v => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(String(v))))));
  let diff = 0;
  for(let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const SECRET_MIN = 32;

export async function handleRemindRequest({ secret, dry }, env, deps){
  if(!env.REMIND_SECRET) return { status: 503, body: { ok: false, error: 'disabled' } };
  if(String(env.REMIND_SECRET).length < SECRET_MIN || !(await safeEqual(secret || '', env.REMIND_SECRET))) return { status: 401, body: { ok: false, error: 'unauthorized' } };
  try{
    const out = await runReminders(env, { ...deps, dry: !!dry });
    return { status: 200, body: { ok: true, ...out } };
  }catch(e){
    console.error('[remind] failed', e && e.message);
    return { status: 500, body: { ok: false, error: 'failed' } };
  }
}
