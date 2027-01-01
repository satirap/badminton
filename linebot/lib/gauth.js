/**
 * Google service-account auth สำหรับ Firestore REST (ไม่ใช้ library ภายนอก)
 * - ไม่ตั้ง GOOGLE_SERVICE_ACCOUNT_JSON → คืน null = ใช้ FIREBASE_API_KEY เหมือนเดิมทุกอย่าง
 * - ตั้งแล้ว → JWT RS256 → แลก access token (cache ไว้จนใกล้หมดอายุ)
 * service account ข้าม Security Rules → ให้สิทธิ์ Cloud Datastore User เท่านั้น เก็บ key ใน Vercel เท่านั้น
 */

let _cache = null;          // { token, exp, key }

const b64urlBytes = bytes => {
  let s = '';
  for(const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const b64urlText = t => b64urlBytes(new TextEncoder().encode(t));

/** ข้อความ error คงที่เสมอ — ห้ามมีชิ้นส่วนของ key/JSON (Node อ้างข้อความต้นทางใน SyntaxError) */
const BAD_SA = 'bad GOOGLE_SERVICE_ACCOUNT_JSON';

function parseSa(raw){
  try{
    let txt = String(raw).trim();
    if(!txt.startsWith('{')) txt = new TextDecoder().decode(Uint8Array.from(atob(txt), c => c.charCodeAt(0)));
    const sa = JSON.parse(txt);
    if(!sa || typeof sa !== 'object' || !sa.client_email || !sa.private_key) throw 0;
    return sa;
  }catch(e){ throw new Error(BAD_SA); }
}

async function signJwt(sa, body, now){
  const iat = Math.floor(now / 1000);
  const head = { alg: 'RS256', typ: 'JWT', kid: sa.private_key_id };
  const claims = { iss: sa.client_email, ...body, iat, exp: iat + 3600 };
  const input = `${b64urlText(JSON.stringify(head))}.${b64urlText(JSON.stringify(claims))}`;
  let key;
  try{
    const pem = String(sa.private_key || '').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
    key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  }catch(e){ throw new Error(BAD_SA); }
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(input)));
  return `${input}.${b64urlBytes(sig)}`;
}

/** @returns {Promise<string|null>} access token หรือ null (= โหมด API key) */
export async function getAccessToken(env, fetchFn, now){
  if(!env.GOOGLE_SERVICE_ACCOUNT_JSON) return null;
  if(_cache && _cache.key === env.GOOGLE_SERVICE_ACCOUNT_JSON && _cache.exp > now) return _cache.token;
  const sa = parseSa(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const jwt = await signJwt(sa, { scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token' }, now);
  const res = await fetchFn('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${jwt}`,
  });
  if(!res.ok) throw new Error(`oauth token ${res.status}`);
  const j = await res.json();
  _cache = { token: j.access_token, exp: now + (Number(j.expires_in) || 3600) * 1000 - 60000,
             key: env.GOOGLE_SERVICE_ACCOUNT_JSON };
  return _cache.token;
}

/** Firebase custom token (เซ็นด้วย key ของ service account เอง) — https://firebase.google.com/docs/auth/admin/create-custom-tokens */
export async function mintCustomToken(env, uid, now, claims){
  const sa = parseSa(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  return signJwt(sa, { sub: sa.client_email, uid, ...(claims ? { claims } : {}),
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit' }, now);
}

/** ใช้ในเทสต์ */
export function _resetAuthCache(){ _cache = null; }
