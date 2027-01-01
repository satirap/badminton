/**
 * LINE Login → Firebase custom token (uid = 'line:<LINE userId>')
 * ออก token ให้ "ทุกคน" ที่ login LINE ผ่าน channel ของเรา — สิทธิ์จริงอยู่ที่ app_admins/{uid} + firestore.rules
 * ห้าม log token / ข้อมูลโปรไฟล์
 */
import { mintCustomToken } from './gauth.js';

const DEFAULT_ORIGIN = 'https://satirap.github.io';
const MAX_BODY = 8192;
const PICTURE_PREFIX = 'https://profile.line-scdn.net/';   // host เดียวกับที่ CSP ของ payment.html อนุญาต

/** ชื่อ/รูปจาก ID token ที่ LINE ยืนยันแล้ว → claim ใน custom token (rules ใช้ตรวจคำขอเข้าทีม · พิมพ์เองไม่ได้)
 *  ตัดชื่อที่ 60 ตัวอักษร · รูปต้องเป็น https จาก profile.line-scdn.net และไม่ยาวเกิน (claim รวมจำกัด ~1000 ไบต์) */
function profileClaims(c){
  const lname = typeof c.name === 'string' ? Array.from(c.name).slice(0, 60).join('') : '';
  const pic = c.picture;
  const lpic = typeof pic === 'string' && pic.length <= 500 && pic.startsWith(PICTURE_PREFIX) ? pic : '';
  return { lname, lpic };
}

export async function handleAuthRequest(request, env, { fetchFn, now = Date.now() }){
  const allowed = env.ALLOWED_ORIGIN || DEFAULT_ORIGIN;
  const originOk = request.headers.get('origin') === allowed;
  const reply = (status, body) => new Response(body ? JSON.stringify(body) : null, { status, headers: {
    'content-type': 'application/json', 'cache-control': 'no-store', vary: 'Origin',
    ...(originOk ? { 'access-control-allow-origin': allowed, 'access-control-allow-methods': 'POST',
                     'access-control-allow-headers': 'content-type' } : {}) } });
  if(!originOk) return reply(403, { error: 'origin' });
  if(request.method === 'OPTIONS') return reply(204);
  if(request.method !== 'POST') return reply(405, { error: 'method' });
  const channel = env.LINE_LOGIN_CHANNEL_ID;
  if(!channel || !env.GOOGLE_SERVICE_ACCOUNT_JSON) return reply(503, { error: 'not configured' });

  if(Number(request.headers.get('content-length')) > MAX_BODY) return reply(413, { error: 'too large' });
  const raw = await request.text().catch(() => '');
  if(raw.length > MAX_BODY) return reply(413, { error: 'too large' });
  let idToken;
  try{ idToken = JSON.parse(raw).idToken; }catch(e){}
  if(typeof idToken !== 'string' || !idToken || idToken.length > 4096) return reply(400, { error: 'bad request' });

  let claims;
  try{
    const res = await fetchFn('https://api.line.me/oauth2/v2.1/verify', { method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id_token: idToken, client_id: channel }).toString() });
    if(!res.ok) return reply(res.status >= 500 ? 502 : 401, { error: 'verify' });
    claims = await res.json();
  }catch(e){ return reply(502, { error: 'verify' }); }
  if(!claims || claims.iss !== 'https://access.line.me' || String(claims.aud) !== String(channel)
     || !(Number(claims.exp) * 1000 > now) || !/^[A-Za-z0-9_-]{1,100}$/.test(claims.sub || ''))
    return reply(401, { error: 'claims' });

  try{ return reply(200, { token: await mintCustomToken(env, `line:${claims.sub}`, now, profileClaims(claims)) }); }
  catch(e){ return reply(500, { error: 'sign' }); }
}
