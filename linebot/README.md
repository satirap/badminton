# LINE bot ตรวจสลิป — ก๊วนอยากตี ต้องได้ตี

สมาชิกโพสต์สลิปในกลุ่ม LINE เหมือนเดิม → bot อ่าน QR บนสลิป → ตรวจกับ API ตรวจสลิป →
บันทึกลง Firestore `slip_payments` → หน้า `payment.html` (admin mode) ติ๊ก "โอน" ให้เอง
หรือขึ้น "🧾 สลิปรอแอดมินตรวจ" ถ้าต้องให้คนตัดสิน

```
สมาชิกส่งรูปสลิปในกลุ่ม
        ↓ webhook
Vercel Function (โฟลเดอร์นี้)
   1. ตรวจลายเซ็นของ LINE
   2. หา QR ในรูป — ไม่มี QR / ไม่ใช่ QR สลิป → เงียบ ไม่ทำอะไร
   3. เคยส่งแล้ว (transRef ซ้ำ) → แจ้งซ้ำ จบ
   4. ส่ง "ข้อความใน QR" ไป API ตรวจสลิป → ได้ชื่อผู้โอน ยอด เวลา ผู้รับ
   5. เพิ่มเอกสารใหม่ slip_payments/{transRef}  (status: new)
        ↓ realtime
payment.html (admin mode)
   - ยอด = 1 คนพอดี + เคยจำผู้โอนคนนี้ (ชื่อเต็มตรง) + ตรวจผ่าน  → ติ๊กโอนอัตโนมัติ (รอบที่ยังเปิด หรือเพิ่งจบไม่เกิน 3 วัน · รอบเก่ากว่านั้นแอดมินเลือกเองในหน้าต่างสลิป)
   - โอนรวมหลายคน / ยอดไม่ลงตัว / ยังไม่รู้จัก / ผิดบัญชี → รอแอดมินเลือกชื่อ
   - 💵 เงินสดรวม: คนเก็บเงินสดโอนยอดรวมเข้าบัญชี → ไม่ติ๊กให้ใคร
   - ทุกครั้งที่แอดมินยืนยัน ระบบจำ "ผู้โอน → ชื่อที่ลงเล่น" ไว้ใช้รอบหน้า (slip_aliases)
```

## สิ่งที่ bot ทำ / ไม่ทำกับข้อมูล

- เพิ่มเอกสารใหม่ใน `slip_payments` เท่านั้น **ไม่แตะ `payment_sessions`** และไม่ลบอะไร
- รูปในกลุ่มไม่ถูกส่งออกไปที่ไหน ส่งเฉพาะข้อความใน QR ของสลิปไปให้ API ตรวจสลิป
- ข้อความแชททั่วไปไม่ถูกเก็บ ยกเว้นข้อความที่คนเดิมพิมพ์ภายใน 3 นาทีหลังส่งสลิป
  (เช่น "ของจิ๊บกับบอย") จะแนบเป็นหมายเหตุของสลิปใบนั้นให้แอดมินเห็น
- ไม่เก็บเลขบัญชีผู้โอน

## ติดตั้ง (ทำครั้งเดียว)

### 1. LINE Official Account + Messaging API
1. สร้าง LINE OA ที่ https://manager.line.biz แล้วเปิดใช้ **Messaging API**
   (เลือก Provider เดียวกับ LIFF ของแอปนี้)
2. OA Manager → ตั้งค่า → ตั้งค่าบัญชี → เปิด **"อนุญาตให้เข้าร่วมกลุ่ม"**
3. OA Manager → ตั้งค่าการตอบกลับ → ปิดข้อความตอบกลับอัตโนมัติ/ข้อความทักทาย · เปิด **Webhook**
4. https://developers.line.biz → channel นี้ จดไว้ 2 ค่า (ห้ามใส่ในไฟล์ใน repo):
   - Basic settings → **Channel secret**
   - Messaging API → **Channel access token (long-lived)** → Issue

### 2. API ตรวจสลิป (เลือก 1 เจ้า)
- **SlipOK** https://slipok.com — ได้ `BRANCH_ID` กับ `API_KEY`
- **EasySlip** https://easyslip.com — ได้ `API_KEY` (ต้องยืนยันตัวตนก่อนใช้)
- **Slip2Go** https://slip2go.com — ได้ Secret key (ดูหัวข้อ "ตั้งค่า Slip2Go" ด้านล่าง)

ดูโควตาฟรี/ราคาปัจจุบันที่หน้าเว็บของผู้ให้บริการก่อนเลือก

### 3. Deploy บน Vercel (ฟรี · ไม่ต้องลงโปรแกรมในเครื่อง)
1. https://vercel.com → Login ด้วย GitHub → **Add New → Project** → เลือก repo `badminton`
2. **Root Directory = `linebot`** · Framework Preset = Other
3. ใส่ Environment Variables ตามตารางด้านล่าง → Deploy
4. จะได้ URL เช่น `https://badminton-slip-bot.vercel.app` — เปิดดูที่ `/api/webhook` ต้องเห็น `slip bot ok`

| ชื่อ | ค่า | จำเป็น |
|---|---|---|
| `LINE_CHANNEL_SECRET` | Channel secret | ✅ |
| `LINE_CHANNEL_ACCESS_TOKEN` | Channel access token | ✅ |
| `FIREBASE_PROJECT_ID` | `badminton-642a3` | ✅ |
| `FIREBASE_API_KEY` | ค่า `apiKey` เดียวกับใน `payment.html` | ✅ |
| `SLIP_PROVIDER` | `slipok` (ค่าเริ่มต้น) · `easyslip` · `slip2go` | |
| `SLIP2GO_SECRET` | Secret key จากหน้า Slip2Go (เก็บใน Vercel เท่านั้น) | ถ้าใช้ Slip2Go |
| `SLIP2GO_BASE_URL` | ค่าเริ่มต้น `https://connect.slip2go.com` (ตั้งเฉพาะเมื่อต้องเปลี่ยน) | |
| `SLIP2GO_AUTH_MODE` | `bearer` (ค่าเริ่มต้น → `Authorization: Bearer <secret>`) · `raw` (→ `Authorization: <secret>`) | |
| `SLIPOK_BRANCH_ID` / `SLIPOK_API_KEY` | จาก SlipOK | ถ้าใช้ SlipOK |
| `EASYSLIP_API_KEY` | จาก EasySlip | ถ้าใช้ EasySlip |
| `RECEIVER_MATCH` | คำที่ต้องพบในผู้รับ คั่นด้วย `,` — ชื่อ (เช่น ชื่อจริงเจ้าของบัญชี) หรือเลขท้ายบัญชี (เช่น `2960`) | แนะนำ |
| `LINE_GROUP_ID` | Group ID ของกลุ่มก๊วน (ได้จากขั้นที่ 5) · **ไม่ตั้ง = bot ไม่รับสลิปจากกลุ่มไหนเลย** (ยังตอบ Group ID ตอนถูกเชิญเข้ากลุ่มอยู่) | ✅ |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | ดู "ลำดับ go-live" ด้านล่าง · **ไม่ตั้ง = bot เก็บชื่อผู้โอนแบบปิดบางส่วน** (ดู "ชื่อผู้โอนถูกปิดบาง") | |
| `LINE_LOGIN_CHANNEL_ID` | Channel ID ของ LINE Login channel ที่เป็นเจ้าของ LIFF ของ `payment.html` (ใช้โดย `/api/auth`) | ✅ (5.7) |
| `ALLOWED_ORIGIN` | origin ที่เรียก `/api/auth` ได้ · ค่าเริ่มต้น `https://satirap.github.io` (ไม่ต้องตั้ง) | |
| `SLIP_MASK_NAMES` | `1` = เก็บชื่อผู้โอนแบบปิดบางแม้มี service account (ใช้ช่วง go-live ก่อน publish rules แล้วลบออก) | |
| `REPLY_MODE` | `all` ตอบทุกสลิป (ค่าเริ่มต้น) · `problems` ตอบเฉพาะที่มีปัญหา · `off` ไม่ตอบ | |

### 4. ผูก Webhook
LINE Developers → Messaging API → Webhook URL = `https://<โปรเจกต์>.vercel.app/api/webhook`
→ กด **Verify** ต้องขึ้น Success → เปิด **Use webhook**

### 5. เชิญ bot เข้ากลุ่ม
เชิญ OA เข้ากลุ่มก๊วน → bot จะตอบ **Group ID** ของกลุ่ม → นำไปใส่ `LINE_GROUP_ID` ใน Vercel
→ Redeploy (หลังจากนี้ bot จะทำงานเฉพาะกลุ่มนี้ และไม่ตอบ Group ID อีก)

### 6. ทดสอบ
1. ส่งสลิปจริง 1 ใบในกลุ่ม → bot ตอบ `✅ รับสลิป … บาท`
2. เปิด `payment.html` → 🔒 เข้าสู่ระบบแอดมิน → แท็บรับเงิน → เห็น "🧾 สลิปรอแอดมินตรวจ"
3. ส่งสลิปเดิมซ้ำ → bot ตอบว่าเคยส่งแล้ว
4. ส่งรูปทั่วไป → bot ต้องเงียบ

ดู log ได้ที่ Vercel → Project → Logs (บรรทัด `[webhook] 200 stored` ฯลฯ)

## ตั้งค่า Slip2Go

1. Vercel → Environment Variables: `SLIP_PROVIDER=slip2go` และ `SLIP2GO_SECRET=<secret key>` → Redeploy
   (`SLIP2GO_BASE_URL` ไม่ต้องตั้ง ใช้ `https://connect.slip2go.com` ให้เอง · endpoint ที่เรียก
   `POST /api/verify-slip/qr-code/info` ส่งเฉพาะข้อความใน QR ไม่ส่งรูป)
2. ยังไม่ยืนยันรูปแบบ header ที่ Slip2Go ต้องการ: เริ่มจาก `bearer` (ค่าเริ่มต้น)
   **ถ้าสลิปขึ้น "ยังไม่ได้ตรวจกับธนาคาร" และใน Vercel Logs เห็น `401001` ให้ตั้ง `SLIP2GO_AUTH_MODE=raw` แล้ว Redeploy**
3. ช่วงทดลอง: 50 token (0.5 token/สลิป = 100 สลิป) หมดอายุ 8 ม.ค. 2027 23:59
   เมื่อหมดช่วงทดลองหรือโควตาหมด สลิปจะไม่หาย แต่ขึ้นเป็น "ยังไม่ได้ตรวจ" (โค้ด `401004`/`401005`)
   และรอแอดมินตรวจเองจนกว่าจะต่อโควตา
4. โค้ดตอบของ Slip2Go: `200000`/`200200` ผ่าน · `200500` สลิปปลอม (bot ปฏิเสธ) · `200404` ธนาคารยังไม่พบรายการ
   (เก็บเป็นยังไม่ตรวจ บอกให้รอ) · `200501` เคยตรวจแล้ว (เก็บ แต่ไม่ติ๊กอัตโนมัติ) · อื่น ๆ = ยังไม่ตรวจ
5. ยังไม่รองรับสลิป TrueMoney (ใช้ endpoint อื่น) — QR ของสลิป TrueMoney จะถูกข้ามเงียบ ๆ เหมือนรูปทั่วไป
6. ไม่มีปุ่ม "ตรวจซ้ำ" ใน 5.5.0 (ถ้ามีในอนาคต การตรวจซ้ำแต่ละครั้งกินโควตา)

## 💵 เงินสดที่เก็บมา

ถ้าคนเก็บเงินสดโอนยอดรวมเข้าบัญชี (เช่น 600 บาท = 5 คน) ให้กด **💵 เงินสดที่เก็บมา** ที่สลิปนั้น (หน้าต่างยืนยันบอกผลข้างเคียงครบ)
- สลิปปิดเป็น `status: cash` ไม่ติ๊กให้ใคร · ให้ติ๊ก "สด" ให้คนที่จ่ายเงินสดเองในรอบ
- ผู้โอนนี้ถูกจำว่าเป็นคนเก็บเงินสด → ไม่ติ๊กอัตโนมัติอีก (ค่าตีของตัวเขาเองติ๊กมือผ่านปุ่ม ✅ ปกติ)
- ยกเลิกสถานะ "คนเก็บเงินสด" ได้ในแอป: เมื่อมีสลิปใหม่ของคนนี้ จะมีปุ่ม **↩️ ยกเลิกสถานะคนเก็บเงินสด** (แก้ field `cashCollector` ใน `slip_aliases` เท่านั้น ไม่ลบอะไร · สลิปที่ปิดเป็น `cash` ไปแล้วไม่ย้อน)

## เตือนค้างจ่าย (GitHub Actions → `/api/remind`)

ทุก 30 นาที GitHub Actions เรียก `POST <URL>/api/remind` → bot อ่านรอบย้อนหลังและคนที่ยังไม่จ่าย
(ไม่นับคนที่ส่งสลิปรอตรวจอยู่) → เตือนตามขั้น (ส่งครั้งเดียวต่อวันต่อขั้น จองด้วยเอกสาร `slip_reminders/<วันที่>_<ขั้น>` · ถ้าวันเดียวมีหลายเอกสารรอบ จะส่งเฉพาะสรุปให้เจ้าของ)

ตั้งค่า:
1. Vercel env: `REMIND_SECRET` (สุ่มยาว ๆ) · `ADMIN_LINE_USER_ID` (LINE Developers → Basic settings → Your user ID
   และเจ้าของต้องเพิ่ม OA เป็นเพื่อน) · `LINE_GROUP_ID` (ตั้งไว้แล้ว) → Redeploy
2. GitHub repo → Settings → Secrets and variables → Actions: secret `REMIND_SECRET` (ค่าเดียวกับ Vercel)
   และ **secret** `REMIND_URL` (เช่น `https://badminton-slip-bot.vercel.app` · เป็น secret เพราะ log ของ Actions เป็น public) — ถ้ายังไม่ตั้ง workflow จะข้ามเฉย ๆ
   log ของ Actions แสดงแค่ status และจำนวน (`checked/due/sent`)
3. ลองก่อน: Actions → slip-reminders → Run workflow (dry_run=1) → ดูชื่อที่จะเตือนใน Vercel Logs
   (ไม่ส่งจริง ไม่เขียน Firestore)

| ชื่อ (Vercel env) | ค่าเริ่มต้น | ความหมาย |
|---|---|---|
| `REMIND_SECRET` | — (ไม่ตั้ง = endpoint ปิด ตอบ 503) | รหัสผ่านของ endpoint · **ยาวอย่างน้อย 32 ตัวอักษร** (สั้นกว่า = ปฏิเสธทุกคำขอ 401) · เรียกได้เฉพาะ POST (อย่างอื่นตอบ 404) |
| `ADMIN_LINE_USER_ID` | — | userId เจ้าของ (ไม่ตั้ง = ข้ามขั้น admin) |
| `REMIND_STAGES` | `g1,admin` | `g1` = ในกลุ่มหลังเลิกเล่น · `g2` = ในกลุ่มเช้าวันถัดไป (ปิดไว้ก่อน) · `admin` = สรุปส่วนตัวถึงเจ้าของ |
| `REMIND_DEFAULT_END` | `22:00` | เวลาเลิกเล่นสำรอง เมื่อโพสต์ลงชื่อไม่มีบรรทัด ⏰ เวลา |
| `REMIND_AFTER_MIN` | `120` | g1 = เวลาเลิกเล่น + ค่านี้ (นาที) |
| `REMIND_MORNING_AT` | `09:00` | g2 = วันถัดไปเวลานี้ |
| `REMIND_ADMIN_AT` | `12:00` | admin = วันถัดไปเวลานี้ (ไม่เร็วกว่า g2) |
| `REMIND_LATE_MAX_MIN` | `360` | ขั้นที่เลยกำหนดเกินนี้ถือว่าพลาด ข้าม (กันเตือนรัวหลังระบบล่ม) |
| `REMIND_LOOKBACK_DAYS` | `3` | ย้อนดูรอบกี่วัน |
| `REMIND_DRY_RUN` | — | `1` = ไม่เขียน Firestore ไม่เรียก LINE |

ข้อควรรู้:
- **ช่วงเงียบ:** ข้อความเข้ากลุ่ม (g1/g2) ไม่ส่งระหว่าง 22:00-08:00 (เวลาไทย) ไม่ว่าโพสต์จะมีเวลาเลิกหรือไม่ — ถ้าถึงกำหนดในช่วงนั้นจะเลื่อนเป็น 08:00 · ข้อความส่วนตัวถึงเจ้าของ (admin) ไม่เลื่อน
- **Log ของ GitHub Actions เป็น public** ในรีโปนี้ — endpoint จึงตอบเฉพาะ "จำนวน" ไม่มีชื่อ/ยอดเงิน · ชื่ออยู่ใน LINE และ Vercel Logs เท่านั้น
- **โควตาข้อความ LINE:** push เข้ากลุ่มนับเป็นจำนวนสมาชิกในกลุ่ม (30 คน × 1 ครั้ง × ~8 รอบ/เดือน = ~240 ข้อความ)
  แผนฟรีมีโควตาเดือนละไม่มาก (ตรวจที่ OA Manager → Usage) · ถ้าโควตาเหลือน้อยกว่าจำนวนสมาชิก bot จะไม่ส่งเข้ากลุ่ม
  แต่ส่งให้เจ้าของพร้อมข้อความให้คัดลอกไปโพสต์เอง · ข้อความถึงเจ้าของนับ 1 ข้อความ · การตอบสลิป (reply) ไม่กินโควตา
- GitHub ปิด schedule เองเมื่อ repo ไม่มีความเคลื่อนไหว 60 วัน (ต้องกด enable ใหม่ที่แท็บ Actions) · schedule ทำงานเฉพาะ branch `main`
  และอาจช้า 5–30 นาที (ทุกขั้นเป็น idempotent จึงไม่เป็นไร)
- ส่งแบบ at-most-once: ถ้า push ล้มเหลวหลังจองแล้ว จะไม่ลองใหม่ (ไม่ให้สแปมกลุ่ม) · เห็นผลใน `slip_reminders/*.result`

## ใครจ่ายให้ใคร (5.6.0)

ในหน้าเก็บเงิน (admin mode) การ์ดผู้เล่นแต่ละคนมีปุ่ม **👤**: แก้ชื่อให้เป็นชื่อที่รู้จัก (เช่น "ชมพู่ ใจกล้า" → "ชมพู่")
และเลือก "ใครจ่ายให้คนนี้" (ไม่เลือก = จ่ายเอง) · ชั้นเดียว: คนที่ถูกจ่ายให้เป็นผู้จ่ายของคนอื่นไม่ได้ และผู้จ่ายที่มีคนในความดูแลต้องย้ายคนเหล่านั้นก่อน
- ข้อมูลอยู่ในฟิลด์ `payerId` ของแต่ละคนใน `players` (ไม่มีฟิลด์/คอลเลกชันใหม่ · เอกสารเก่าไม่มี = จ่ายเอง · กองกลางคิดเหมือนเดิม)
- **แสดงเฉพาะในโหมดแอดมิน** "จ่ายโดย X", "รวม N คน · ยอด", "โอนรวมกับ …" สมาชิกทั่วไปไม่เห็นบนหน้าเว็บ
  **ไม่ใช่ความลับ:** แค่ไม่แสดงบนหน้าสมาชิก — `payerId` อยู่ใน `payment_sessions` · รอบที่เปิดอยู่อ่านได้ทุกคน · รอบที่จบแล้วเฉพาะแอดมิน ·
  และข้อความเตือนในกลุ่ม LINE แสดงชื่อเพื่อนที่ผู้จ่ายดูแล
- สลิปของเพื่อนที่จ่ายแล้ว ไม่ติ๊กผู้จ่ายที่ยังค้าง — ขึ้นเตือน "อาจโอนซ้ำ" แทน
- สลิป: ยอด = ค่าตีคนละ × จำนวนคนค้างของทั้งกลุ่มพอดี และชื่อเต็มผู้โอนตรง → ติ๊กทั้งกลุ่มพร้อมกัน · ยอดอื่น/หลายกลุ่ม/ค้างสองรอบ → แอดมินเลือกเอง (ไม่ติ๊กบางส่วน) ·
  ผู้จ่ายที่จ่ายของตัวเองแล้วยังจ่ายให้เพื่อนทีหลังได้
- เตือนในกลุ่ม LINE: `• ชมพู่ + เพื่อนชมพู่ ค้างรวม 240 บาท` (ผู้จ่ายยังไม่จ่าย) หรือ `• เพื่อนชมพู่ (ชมพู่ดูแล) ค้าง 120 บาท` (ผู้จ่ายจ่ายส่วนตัวแล้ว — ยอดนับเฉพาะเพื่อน) — **แสดงชื่อเพื่อนในกลุ่ม** (เจ้าของเลือก) ·
  ปิดท้ายด้วย "ถ้าจ่ายแล้ว ขออภัยนะ แจ้งแอดมินได้เลย" ·
  ข้อความส่วนตัวถึงเจ้าของมีรายชื่อเต็มและยอดรวม · ถ้าคนใดในกลุ่ม (หรือผู้จ่าย) มีสลิปรอตรวจอยู่ จะไม่ตามทั้งกลุ่ม
- **Deploy bot และหน้าเว็บพร้อมกัน** — bot รุ่น 5.5.0 ไม่รู้จัก `payerId` และจะเตือนเพื่อนเป็นรายชื่อแยก

## 🔒 ยืนยันบิล

ปุ่มใต้ "ราคาที่จะแจ้ง": ล็อกราคา/คน หลังล็อกคนที่เพิ่มทีหลังจ่ายเท่าเดิม ส่วนเกินเข้ากองกลางผ่านสูตรเดิม
(ไม่มีการเขียนกองกลางเพิ่ม) · ถ้าต้นทุนขึ้นจนส่วนเกินติดลบ จะบันทึกเป็น 0 ส่วนที่ขาดไม่ถูกติดตาม · กดอีกครั้งเพื่อปลดล็อก

## 🧾 ประวัติรับเงิน · 🆔 สมาชิกประจำ · ⚙️ วิธีคิดเงิน (5.7.0)

ข้อมูลใหม่ใน Firestore (แอปสร้างเองตอนใช้งาน ไม่ต้องสร้างล่วงหน้า ไม่มีการย้ายของเก่า):

| ที่เก็บ | เก็บอะไร | สิทธิ์ |
|---|---|---|
| `payment_sessions/{id}/ledger/{entryId}` (subcollection) | รายการรับเงิน/ยกเลิก: ใคร กด เมื่อไร เท่าไร | เพิ่มได้เฉพาะแอดมิน/คนเก็บเงิน · **แก้/ลบไม่ได้** · อ่านเฉพาะแอดมิน |
| `member_roster/{id}` | สมาชิกประจำ: ชื่อ + ชื่อที่เคยใช้ | แอดมินเท่านั้น · ลบไม่ได้ |
| `members/{id}` (เดิม) | ข้อมูลเก่า 44 รายการ (name, playCount, lastPlayedAt · อัปเดตล่าสุด พ.ค. 2026) ไม่มีโค้ดใน repo ใช้ · 5.7.0 ไม่อ่าน/ไม่เขียน · rules ใหม่ไม่มี match จึงปิดอ่าน/เขียนจากเว็บ แต่ข้อมูลยังอยู่ครบ |
| `app_settings/billing` | ค่าตั้งต้นของก๊วน: หารเท่า/บุฟเฟต์ | แอดมินเท่านั้น |

ฟิลด์ใหม่ที่ทุกคนอ่านได้ในรอบที่เปิด: `players[].memberId` `payK` `payAmt` และ `billing` ของรอบ

- ประวัติ: ปุ่ม 🧾 บนการ์ด หรือ "🧾 ประวัติรับเงินรอบนี้" · ติ๊กก่อน 5.7.0 ขึ้นว่า "ระบบเดิม" · ลบรอบด้วย 🗑 ประวัติยังอยู่ · ลบ/เคลียร์คนที่จ่ายแล้วได้ครั้งละไม่เกิน 15 คน
- สมาชิก: 👤 → เลือกหรือ "➕ สมาชิกใหม่" · ระบบแนะนำจากชื่อที่ตรงพอดีเท่านั้น แอดมินกดยืนยันเอง
- วิธีคิดเงิน: ⚙️ ในแท็บ 💰 คำนวณราคา · ค่าตั้งต้นใช้กับรอบใหม่ · รอบที่เปิดอยู่ต้องติ๊ก "ใช้กับรอบที่เปิดอยู่ตอนนี้ด้วย"

**สิ่งที่เจ้าของต้องทำ:** publish `firestore.rules` ตาม "ลำดับ go-live" (ก่อน publish ของใหม่ทั้งสามอย่างขึ้นกับ rules เก่าว่ายอมให้เขียนหรือไม่ — ดูคำเตือนในขั้น 3 ของ go-live) · deploy bot พร้อมหน้าเว็บ (`core.js` ต้องคิดยอด `amountOwed` ตรงกัน) ·
ตั้ง `label` ใน `app_admins` ของแต่ละคน (ชื่อที่จะขึ้นในประวัติ) · ถ้าจะใช้บุฟเฟต์ กด ⚙️ ตั้งราคา · เพิ่มคอลเลกชันใหม่ในขั้นตอนสำรองข้อมูล

ข้อจำกัดที่รู้แล้ว: ถ้าเครื่องที่ข้อมูลเก่าเขียนรายชื่อทับการติ๊กของเครื่องอื่น 🧾 จะขึ้น ⚠️ หรือไม่มีรายการ และ**การติ๊กคนนั้นอีกครั้งอาจถูกปฏิเสธ** (id รายการซ้ำ) ทำให้เครื่องนั้นบันทึกรอบไม่ได้ (ขึ้น ⚠️)

## ความปลอดภัย (5.7.0)

แอดมินและคนเก็บเงิน **login ด้วย LINE** (ปุ่ม 🔒 · ใช้ในแอป LINE ได้เลย) แทนรหัส PIN เดิม · สมาชิกไม่ต้อง login
`payment.html` ส่ง LINE ID token ให้ `/api/auth` → bot ตรวจกับ LINE → ออก Firebase custom token (uid = `line:<LINE userId>`)
สิทธิ์อยู่ในเอกสาร `app_admins/{uid}` ที่เจ้าของเพิ่มเองใน console (เก็บเฉพาะ uid ไม่เก็บอีเมล · ไม่มี uid ใน repo) · ตัวบังคับจริงคือ `firestore.rules`

| บทบาท | อ่าน | เขียน |
|---|---|---|
| แอดมิน (`role: admin`) | ทุกอย่างของหน้าเก็บเงิน: รอบทั้งหมด กองกลาง สต็อก สลิป | ได้ทั้งหมด (สลิปลบ/สร้างไม่ได้) |
| คนเก็บเงิน (`role: cashier`) | รอบที่เปิดอยู่ | ติ๊กเงินสด/โอนในรอบที่เปิดอยู่ · แก้ราคา ค่าใช้จ่าย วิธีคิดเงิน ล็อกบิล จบรอบ ลบ เพิ่ม-ลบจำนวนคนไม่ได้ · ยกเลิกติ๊กจากระบบเดิมไม่ได้ (ให้แอดมิน) |
| สมาชิก (ไม่ login) และคน login LINE ที่ไม่มีใน `app_admins` | รอบที่เปิดอยู่ | ไม่ได้เลย |

ยังมองเห็นได้โดยทุกคน: **รอบที่เปิดอยู่** (ชื่อเล่น ติ๊กจ่าย ราคา และ `players[].payerId` / `slipRef`)
เพราะสมาชิกอ่านเอกสารนี้ใน LINE โดยไม่ login และ Firestore ซ่อนบางฟิลด์ในเอกสารไม่ได้ · `payerId` ถูกพิมพ์ในข้อความเตือนในกลุ่มอยู่แล้ว ·
`slipRef` เป็นรหัสสลิป บอกได้แค่ว่าคนกลุ่มนี้โอนรวมกัน ไม่บอกชื่อจริง/ธนาคาร

ข้อจำกัดที่ต้องรู้:
- ช่องเขียน/ลบ `payment_sessions` ของคนทั่วไป **ปิดแล้ว** (หลัง publish rules)
- กฎตรวจ element ใน array ไม่ได้: คนเก็บเงินที่เขียนเองผ่าน console/SDK ยังแก้ชื่อ/`payerId` **สลับคนในรายชื่อ** (จำนวนเท่าเดิม) หรือเปลี่ยนติ๊ก/ตัวนับยอดโดยไม่ลงประวัติได้ (ยอมรับ เพราะเจ้าของเป็นคนเลือกคนเก็บเงิน)
- ประวัติรับเงินยืนยันได้ว่า **ใคร** กด **เมื่อไร** แต่ยอดเป็นค่าที่เครื่องนั้นส่งมา (rules ตรวจแค่ว่ามากกว่า 0 และการยกเลิกตรงกับรายการรับเงิน)
- login อยู่แค่ในแท็บที่เปิด (ปิดหน้า = ต้องกด 🔒 เข้าใหม่)
- `players` `scores` `config` `play_sessions` (หน้า index/admin/pairing/randomize) ยังเปิดสาธารณะเหมือนเดิม

งานที่ยังค้าง (ยังไม่ทำในรุ่นนี้):
- **เจ้าของต้องตัดสินใจก่อน go-live — สำรองข้อมูลหลัง publish rules:** apiKey สาธารณะจะอ่าน `slip_*` `app_admins` `members` `app_settings` กองกลาง สต็อก รอบที่จบแล้ว และ `ledger` ไม่ได้อีก วิธีใน CLAUDE.md จึงใช้ไม่ได้ ต้องมีวิธีใหม่ (เช่น script ด้วย service account บนเครื่องเจ้าของ) และเพิ่ม `members` `app_settings` `app_admins` `slip_reminders` `payment_sessions/*/ledger` ในรายการของ CLAUDE.md
- **`admin.html`** ยังใช้รหัสผ่านที่อยู่ใน source และคอลเลกชันของมันยังเขียนได้สาธารณะ
- `versions/v2-court-hours-numeric/payment.html` ยังอยู่บน Pages (หลัง publish rules จะอ่านได้แค่รอบที่เปิด เขียนไม่ได้)

## ตั้งค่า LINE Login สำหรับแอดมิน (ทำครั้งเดียว)

1. https://developers.line.biz → Provider เดิม → **LINE Login channel ที่มี LIFF `2009832825-Uo5Kt0iQ`** (ค่า `LIFF_ID` ใน `payment.html`)
   - Basic settings → คัดลอก **Channel ID** (ควรเป็น `2009832825`) → Vercel env `LINE_LOGIN_CHANNEL_ID` → Redeploy
   - สถานะ channel ต้องเป็น **Published** (ถ้าเป็น Developing เฉพาะคนใน role ของ channel เท่านั้นที่ login ได้)
   - แท็บ LIFF → Endpoint URL ต้องเป็น `https://satirap.github.io/badminton/payment.html` · **Scopes ต้องติ๊ก `openid`**
2. ถ้า Endpoint URL ของ LIFF เดิมไม่ใช่ `payment.html`: LIFF → **Add** → Size `Full` · Endpoint URL ตามข้อบน · Scopes `openid` `profile` (และ `chat_message.write` ถ้าใช้) ·
   เปิด shareTargetPicker → คัดลอก LIFF ID ใหม่ใส่ `const LIFF_ID` ใน `payment.html` และใช้ Channel ID ของ channel นั้น
3. Firebase console → **Authentication → Get started** (ไม่ต้องเปิด provider ใด ๆ — custom token ใช้ได้เลย) ·
   ถ้า Browser API key ถูกจำกัดใน Google Cloud → Credentials ต้องอนุญาต **Identity Toolkit API** และ **Token Service API**
4. service account ตัวเดียวกับ `GOOGLE_SERVICE_ACCOUNT_JSON` เซ็น token ด้วย key ของตัวเอง จึง **ไม่ต้องเพิ่ม role**
   (ถ้าทดสอบแล้วพบว่าต้องใช้จริง ให้เจ้าของเพิ่ม role **Service Account Token Creator**)
5. URL ของ bot ใน `payment.html` ตั้งไว้แล้ว: `const AUTH_URL = 'https://badminton-linebot.vercel.app/api/auth';` (เป็น URL สาธารณะ ไม่ใช่ความลับ · ถ้าเปลี่ยนโดเมน Vercel ต้องแก้ตรงนี้)
   ดูโดเมนที่ Vercel → Project → Settings → Domains · **ต้องเป็นของโปรเจกต์เราเท่านั้น ห้ามเดา** (ID token ของแอดมินถูกส่งไปที่นี่) ·
   ถ้าค่านี้ว่าง แอดมินจะ login ไม่ได้ · **ถ้าเปลี่ยนโดเมน ต้องแก้ `connect-src` ใน `<meta http-equiv="Content-Security-Policy">` ด้วย** ไม่งั้นเบราว์เซอร์บล็อกการ login

## ลำดับ go-live (ห้ามสลับลำดับ)

ทำในวันที่ไม่มีตี ช่วงกลางวัน (สลิปเข้าน้อย) · **ห้ามข้าม "หยุดถ้า"**

**0. เตรียม (ยังไม่เปลี่ยนอะไร)**
1. **สำรองทุก collection** ไป `backups/<timestamp>/` ตาม CLAUDE.md และตรวจจำนวน: `payment_sessions` `pool_state` `shuttle_stock` `slip_payments` `slip_aliases` `slip_reminders` `app_admins` `players` `scores` `config` `play_sessions` `members` (เดิม) `member_roster` `app_settings` และ subcollection `payment_sessions/*/ledger` ทุกรอบ (สามอย่างหลังมีเมื่อใช้ 5.7.0 แล้ว · ต้องสำรองก่อน publish rules ครั้งถัด ๆ ไป) · **ต้อง deploy bot พร้อมหน้าเว็บ** (`core.js` `amountOwed`)
   — เป็นการสำรองรอบสุดท้ายที่ apiKey สาธารณะยังอ่านได้
2. Firestore → Rules → **คัดลอก rules ปัจจุบันเก็บในโฟลเดอร์ backup** · ดูว่ามีวันหมดอายุ `request.time < timestamp.date(...)` ไหม (แท็บ Rules มี version history ด้วย)

3. **ดูรูปแบบ rules ที่ใช้จริง** (จากข้อ 2) เพราะผลช่วงหลัง deploy เว็บแต่ยังไม่ publish ต่างกัน:
   | rules ที่ใช้อยู่ | หลัง deploy 5.7.0 ก่อน publish |
   |---|---|
   | เปิดหมด `match /{document=**} { allow read, write: if true; }` | login ได้ ติ๊กได้ · แต่ `ledger` `member_roster` `app_settings` `app_admins` เปิดให้ทุกคนจนกว่าจะ publish |
   | แยกตาม collection และ **ไม่มี** `app_admins` | login แล้วขึ้น "ตรวจสิทธิ์ไม่สำเร็จ (ออฟไลน์?)" (ไม่ได้ออฟไลน์) · **ไม่มีใครเขียนได้เลย** หน้าเป็นอ่านอย่างเดียว |
   | มี `app_admins` แต่ **ไม่ครอบ** `payment_sessions/*/ledger` | login ได้ แต่การติ๊กเด้งกลับ บันทึกไม่ได้ |

   สองแบบหลัง: เตรียมขั้น 4 ให้พร้อม publish ต่อจากขั้น 3 ทันที
4. **สร้างสิทธิ์เจ้าของล่วงหน้า (ก่อน deploy เว็บ):** Firestore → Data → `app_admins` → Document ID = `line:` + ค่า `ADMIN_LINE_USER_ID` (เช่น `line:Uxxxx…`) → `role` (string) = `admin` · `label` = ชื่อเรียก
   (ใช้ได้เมื่อ bot กับ LINE Login channel อยู่ Provider เดียวกัน · ตอน login ในขั้น 3 ถ้า UID ที่แสดงไม่ตรง ให้สร้างเอกสารใหม่ตาม UID นั้น)

**1. Firebase Auth + LINE** — ทำหัวข้อ "ตั้งค่า LINE Login สำหรับแอดมิน" ข้อ 1-4 · Anonymous provider ปิดไว้ (ถ้าเคยเปิด ปิดหรือไม่ก็ได้ rules ไม่รับ)

**2. Vercel env (ใส่ให้ครบก่อน deploy โค้ด)**
1. ของ 5.5/5.6 ตามตาราง: `LINE_GROUP_ID` (**จำเป็นตั้งแต่ 5.6**) · `RECEIVER_MATCH` · `SLIP_PROVIDER` + `SLIP2GO_SECRET` · `REMIND_SECRET` (≥32 ตัว) · `ADMIN_LINE_USER_ID` · `REMIND_STAGES`
2. GitHub → Settings → Secrets → Actions: `REMIND_SECRET` และ `REMIND_URL`
3. service account: Google Cloud console → IAM → Service Accounts → `slip-bot` role **Cloud Datastore User** → JSON key → Vercel `GOOGLE_SERVICE_ACCOUNT_JSON` (Sensitive) → **ลบไฟล์ที่ดาวน์โหลด**
4. `LINE_LOGIN_CHANNEL_ID` และ `SLIP_MASK_NAMES` = `1`

**3. Deploy 5.7.0 (เว็บ + bot พร้อมกัน · rules เก่ายังใช้อยู่)**
⚠️ ตั้งแต่ 5.7.0 การติ๊กเขียนรอบ + `ledger` ในครั้งเดียว · ดู rules เก่า (ข้อ 0.2) ก่อน: ถ้าไม่มีกฎที่ครอบ subcollection (เช่น `match /{document=**}` ที่ allow) **การติ๊กจะบันทึกไม่ได้เลยจนกว่าจะ publish rules** — ทำขั้น 3-4 ต่อกันให้จบ และอย่าติ๊กระหว่างนั้น
1. **Deploy bot ก่อนหน้าเว็บ** แล้วทดสอบ `/api/auth` (ไม่ใช้ token จริง):
   ```
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://badminton-linebot.vercel.app/api/auth \
     -H 'Origin: https://satirap.github.io' -H 'content-type: application/json' -d '{"idToken":"x"}'
   ```
   ต้องได้ **401** · `404` = ยังไม่ deploy · `503` = env ไม่ครบ · `403` = `ALLOWED_ORIGIN` ผิด — **หยุดถ้าไม่ใช่ 401** (401 ยังไม่ยืนยันว่า Channel ID และ key ถูก ต้องดูตอน login จริงในข้อ 3)
   จากนั้น ตรวจว่า `AUTH_URL` ตรงกับโดเมน Vercel จริง (ข้อ 5 ของหัวข้อตั้งค่า) + bump patch ตาม CLAUDE.md → deploy เว็บ (commit → `main` → push) · ตรวจว่าหน้าจริงแสดงเวอร์ชันใหม่และ hash ตรง
2. ส่งสลิปทดสอบ: Vercel log ต้องเห็น **`[fs] auth=sa`** + `stored` · ชื่อในเอกสารใหม่ถูกปิดบาง (`สมชาย ใ.`) · **หยุดถ้าเป็น `auth=apikey`** (ห้าม publish rules)
3. เจ้าของ เปิด `payment.html` ใน LINE → 🔒 → `เข้าสู่ระบบด้วย LINE` → ต้องเป็น 🔓 (สร้างสิทธิ์ไว้แล้วในข้อ 0.4)
   - **หยุดถ้า login ไม่สำเร็จ:** "บัญชี LINE ตรวจสอบไม่ผ่าน" = Channel ID ผิด · "ระบบเข้าสู่ระบบยังตั้งค่าไม่ครบ" = env/origin/key (ดูสถานะใน Vercel log `[auth]`)
4. ถ้าขึ้น "ยังไม่ได้รับสิทธิ์" → `📋 คัดลอก UID` → สร้าง `app_admins/<UID>` ตามข้อ 0.4 → โหลดหน้าใหม่
5. ตรวจว่า ประวัติโหลดได้ + กล่องสลิปมีสลิปทดสอบ
6. **แอดมินคนที่ 2:** ทำข้อ 3-5 บนมือถือของเขา (`role` = `admin`) · ถ้ามีคนเก็บเงินแยก ทำเหมือนกันด้วย `role` = `cashier` (เห็น 💵 ติ๊กได้ใน 📥 รับเงิน)
7. เอกสาร `app_admins` เก่าจาก 5.5 (uid แบบ anonymous) ไม่มีผลแล้ว · เจ้าของลบเองใน console ได้
8. Reminder dry run: Actions → slip-reminders → Run workflow `dry_run=1` → ดูชื่อใน Vercel log

**4. Publish rules**
1. Firestore → Rules → วาง `firestore.rules` จาก `main`
2. **Rules Playground** ต้องได้ตามนี้: ไม่ login `get /payment_sessions/<id รอบเปิด>` Allow · `get <id รอบจบ>` Deny · `delete /payment_sessions/<id>` Deny ·
   login UID = `line:U…` ของแอดมิน: `get /slip_payments/<id>` Allow, `delete /payment_sessions/<id>` Allow (จำลองเท่านั้น) · UID มั่ว: `get /slip_payments/<id>` Deny ·
   UID คนเก็บเงิน (ถ้ามี): `update` รอบเปิดเป็น `{status:'complete'}` Deny · `update` เปลี่ยน `perPerson` หรือ `billing` Deny · `get /payment_sessions/<id>/ledger/p_x_1` Deny ·
   UID มั่ว: `get /member_roster/x` Deny · `get /app_settings/billing` Deny · UID แอดมิน: `get /member_roster/x` Allow
   (การสร้างรายการ `ledger` จำลองใน Playground ไม่ได้ครบ — ตรวจด้วยการติ๊กจริงแล้วเปิด 🧾 หลัง publish)
3. **Publish** รอราว 1 นาที
4. ตรวจด้วย apiKey สาธารณะ (อ่านอย่างเดียว · ตัว DELETE ชี้ id ที่ไม่มีจริง)
   ```
   K=<apiKey>; B="https://firestore.googleapis.com/v1/projects/badminton-642a3/databases/(default)/documents"
   curl -s -o /dev/null -w '%{http_code}\n' "$B/slip_payments?pageSize=1&key=$K"          # 403
   curl -s -o /dev/null -w '%{http_code}\n' "$B/payment_sessions?pageSize=1&key=$K"       # 403 (ไม่กรอง)
   curl -s -o /dev/null -w '%{http_code}\n' "$B/pool_state/singleton?key=$K"             # 403
   curl -s -o /dev/null -w '%{http_code}\n' -X POST "$B:runQuery?key=$K" -H 'content-type: application/json' \
     -d '{"structuredQuery":{"from":[{"collectionId":"payment_sessions"}],"where":{"fieldFilter":{"field":{"fieldPath":"status"},"op":"EQUAL","value":{"stringValue":"open"}}},"limit":1}}'   # 200
   curl -s -o /dev/null -w '%{http_code}\n' -X DELETE "$B/payment_sessions/zz_rules_probe_does_not_exist?key=$K"   # 403
   ```
   แล้วเช็ก: มือถือสมาชิก (ใน LINE) เห็นรายชื่อ ไม่มี `⚠️` · แอดมินติ๊ก/ลบ/ดูประวัติ กองกลาง สต็อก/กดสลิปได้ · คนเก็บเงินติ๊กได้ · สลิปใหม่ `auth=sa` `stored` · index/pairing ใช้ได้
5. Vercel: **ลบ `SLIP_MASK_NAMES`** → Redeploy → สลิปทดสอบเก็บชื่อเต็ม (อ่านได้เฉพาะแอดมิน)

**5. ย้อนกลับ (ลำดับสำคัญ: โค้ดเก่าใช้กับ rules ใหม่ไม่ได้)**
1. **Rules ก่อน:** Firestore → Rules → version history (หรือข้อความจากข้อ 0.2) → Publish · แล้ว **ตั้ง `SLIP_MASK_NAMES=1` และ Redeploy ทันที** (ข้อมูลกลับมาอ่านได้สาธารณะ)
2. เว็บ/bot เฉพาะเมื่อ 5.7 เองมีปัญหา: บน `main` `git revert` commit ของ 5.7 → push → ตรวจเวอร์ชัน · Vercel → Deployments → ตัวก่อนหน้า → **Instant Rollback**
   - ⚠️ **ชื่อจริงที่เก็บตั้งแต่ข้อ 4.5 จะกลับมาอ่านได้สาธารณะ** ทันทีที่ย้อน rules (`SLIP_MASK_NAMES=1` มีผลเฉพาะสลิปใหม่) · ถ้าต้องเอาออก เจ้าของจัดการเองใน console (แอปลบสลิปไม่ได้)
   - ย้อนแค่ rules พอเฉพาะเมื่อ rules เก่ายอมให้เขียน subcollection `ledger` (ดูข้อ 4) ไม่งั้นต้องย้อนเว็บ+bot ด้วย · **ห้าม** ย้อนเว็บไป ≤5.6 ขณะ rules 5.7 ยังใช้อยู่ (แอดมิน PIN จะเขียนไม่ได้)
3. ข้อมูล: ไม่มีการย้าย/ลบ · backup จากข้อ 0.1 มีไว้ให้เจ้าของกู้เองถ้าจำเป็น
4. ของ 5.7.0 ที่ค้างหลังย้อน: `ledger` `member_roster` `app_settings` และฟิลด์ `memberId` `payK` `payAmt` `billing` ทิ้งไว้ได้ โค้ดเก่าไม่อ่าน ·
   ย้อนแค่ rules: ประวัติ/สมาชิก/วิธีคิดเงินของ 5.7.0 จะเขียนตาม rules เก่าที่ใช้อยู่ (ถ้า rules เก่าไม่ยอมให้เขียน subcollection `ledger` การติ๊กจะบันทึกไม่ได้ทั้งชุด ต้องย้อนเว็บด้วย) ·
   ย้อนเว็บ+bot: ติ๊กระหว่างนั้นไม่มีในประวัติ (ขึ้น ⚠️ หลังอัปกลับ) และรอบบุฟเฟต์จะถูกโค้ดเก่าคิดแบบหารเท่า — **จบหรือเปลี่ยนรอบบุฟเฟต์เป็นหารเท่าก่อนย้อน**

## ถ้าแอดมิน login ไม่ได้ (ทางกลับเข้า)

สาเหตุที่เป็นได้: `/api/auth` หรือโปรเจกต์ Vercel ล่ม/เปลี่ยนโดเมน · `LINE_LOGIN_CHANNEL_ID` ผิด · LINE channel ถูกกลับเป็น Developing · key ของ service account ถูกลบ/หมุน (กระทบ bot ด้วย)

1. เจ้าของแก้ข้อมูลที่จำเป็นได้เสมอใน Firebase console → Firestore → Data
2. ต้องกลับไปเก็บเงินในแอปทันที: Firebase console → Firestore → Rules → version history → เลือก rules เดิม → **Publish** แล้ว **ย้อนเว็บด้วย** (ข้อ 5.2) — หน้า 5.7.0 ต้อง login เสมอ ย้อนแค่ rules ยังติ๊กไม่ได้ · ตั้ง `SLIP_MASK_NAMES=1` และ Redeploy (ดูคำเตือนข้อ 5)
3. แก้สาเหตุแล้วทำขั้น 3-4 ใหม่

## เทสต์

```
cd linebot && npm test                      # bot
node tools/test/payment-slip.pw.mjs         # หน้าเว็บ (fake Firebase)
cd tools/test/rules && npm i && npm test    # rules + หน้าเว็บกับ emulator (ต้องมี Java · `npm test` รัน payment-slip ให้เองก่อน เพื่อสร้าง payload ของคนเก็บเงิน)
```

### ชื่อผู้โอนถูกปิดบาง (ถ้ายังไม่ได้ตั้ง service account)

ระหว่างที่ Firestore ยังอ่านได้สาธารณะ bot ที่ไม่มี `GOOGLE_SERVICE_ACCOUNT_JSON` จะ **ไม่เก็บชื่อเต็มจากธนาคาร** — เก็บเป็น "ชื่อ + ตัวแรกของนามสกุล + ." เช่น `สมชาย ใจดี` → `สมชาย ใ.`
(ตัดคำนำหน้านาย/นาง/นางสาว/Mr ออก · ชื่อคำเดียวเก็บตามเดิม) · ข้อความตอบในกลุ่มก็ใช้ชื่อที่ปิดบางนี้ · ไม่มี log เพิ่ม
- ระบบจำผู้โอน (`slip_aliases`) และการจับคู่ยังทำงานด้วยชื่อที่ปิดบางนี้ · คนสองคนที่ชื่อต้นเหมือนกัน นามสกุลขึ้นต้นเหมือนกัน และใช้ธนาคารเดียวกันจะถูกจำเป็นคนเดียวกัน (ตรวจตอนยืนยันทุกครั้ง)
- ตั้ง service account แล้ว (`auth=sa`) และไม่ได้ตั้ง `SLIP_MASK_NAMES=1` สลิปใหม่เก็บชื่อเต็มเหมือนเดิม — ชื่อที่ระบบจำไว้จากสลิปแบบปิดบางเป็นคนละ key ต้องให้แอดมินเลือกชื่อครั้งแรกอีกรอบต่อผู้โอน
- สลิปที่เก็บไว้แล้วก่อนหน้านี้ยังมีชื่อเต็มอยู่ใน Firestore — ถ้าห่วง ให้ใช้ปุ่มในแอป/console ตามกฎ "ห้ามลบข้อมูลเอง" (แอดมินจัดการเอง)

## ข้อจำกัดที่ควรรู้

- การติ๊กอัตโนมัติเกิดเมื่อมีเครื่องที่เปิด `payment.html` ใน **admin mode** อยู่
  ถ้าไม่มีใครเปิด สลิปจะรอไว้ แล้วจับคู่ทันทีที่แอดมินเปิดหน้า
- รอบแรก ๆ ระบบยังไม่รู้จักใคร แอดมินต้องเลือกชื่อเองก่อน 1 ครั้งต่อผู้โอน
- ถ้า API ตรวจสลิปล่ม/โควตาหมด สลิปยังถูกเก็บ แต่ขึ้นว่า "ยังไม่ได้ตรวจกับธนาคาร" และไม่ติ๊กเอง
- สลิปบางธนาคาร (BBL, SCB บางช่วง) ตรวจได้ช้ากว่าเวลาโอนไม่กี่นาที — จะเข้าเคสข้างบน
- สลิปโอนช้าจับคู่รอบเก่าได้ (ย้อนหลัง 60 วัน) ไม่มีข้อจำกัด 48 ชม. แล้ว · ติ๊กอัตโนมัติเฉพาะรอบที่เพิ่งจบไม่เกิน 3 วัน · ก่อนใช้จริงแนะนำให้ตรวจว่ารอบเก่า ๆ ที่จบแล้วมีคน "ค้าง" ค้างอยู่กี่คน (อาจจ่ายสดไปแล้วแต่ไม่ได้ติ๊ก)
- จนกว่าจะ publish `firestore.rules` Firestore ของโปรเจกต์นี้ยังเปิดอ่าน/เขียนได้โดยไม่ต้อง login ชื่อผู้โอนในสลิปจึงอ่านได้
  โดยคนที่รู้ project id เช่นเดียวกับข้อมูลรอบเก็บเงินเดิม (ดูหัวข้อ "ความปลอดภัย")
