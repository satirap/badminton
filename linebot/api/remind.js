/**
 * Vercel Function — เตือนค้างจ่าย (เรียกจาก GitHub Actions: .github/workflows/remind.yml)
 * response มีแต่จำนวน ไม่มีชื่อ (log ของ Actions เป็น public)
 */
import { handleRemindRequest } from '../lib/remind.js';

export const config = { maxDuration: 30 };

export default {
  async fetch(request){
    if(request.method !== 'POST') return new Response('remind ok', { status: 200 });
    const dry = new URL(request.url).searchParams.get('dry') === '1';
    const out = await handleRemindRequest(
      { secret: request.headers.get('x-remind-secret') || '', dry },
      process.env, { fetchFn: fetch });
    console.log('[remind]', out.status, JSON.stringify(out.body));
    return new Response(JSON.stringify(out.body), {
      status: out.status, headers: { 'content-type': 'application/json' },
    });
  },
};
