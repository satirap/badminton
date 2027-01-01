/**
 * Vercel Function — แลก LINE ID token เป็น Firebase custom token (ใช้โดยปุ่ม 🔒 ใน payment.html)
 * env: LINE_LOGIN_CHANNEL_ID · GOOGLE_SERVICE_ACCOUNT_JSON · ALLOWED_ORIGIN (ไม่บังคับ)
 */
import { handleAuthRequest } from '../lib/auth.js';

export const config = { maxDuration: 15 };

export default {
  async fetch(request){
    const res = await handleAuthRequest(request, process.env, { fetchFn: fetch });
    console.log('[auth]', request.method, res.status);   // สถานะเท่านั้น — ห้าม log token/โปรไฟล์
    return res;
  },
};
