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
| `LINE_GROUP_ID` | Group ID ของกลุ่มก๊วน (ได้จากขั้นที่ 5) | แนะนำ |
| `REPLY_MODE` | `all` ตอบทุกสลิป (ค่าเริ่มต้น) · `problems` ตอบเฉพาะที่มีปัญหา · `off` ไม่ตอบ | |

### 4. ผูก Webhook
LINE Developers → Messaging API → Webhook URL = `https://<โปรเจกต์>.vercel.app/api/webhook`
→ กด **Verify** ต้องขึ้น Success → เปิด **Use webhook**

### 5. เชิญ bot เข้ากลุ่ม
เชิญ OA เข้ากลุ่มก๊วน → bot จะตอบ **Group ID** ของกลุ่ม → นำไปใส่ `LINE_GROUP_ID` ใน Vercel
→ Redeploy (หลังจากนี้ bot จะทำงานเฉพาะกลุ่มนี้ และไม่ตอบ Group ID อีก)

### 6. ทดสอบ
1. ส่งสลิปจริง 1 ใบในกลุ่ม → bot ตอบ `✅ รับสลิป … บาท`
2. เปิด `payment.html` → ปลดล็อก admin → แท็บรับเงิน → เห็น "🧾 สลิปรอแอดมินตรวจ"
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

## 💵 เงินสดรวม

ถ้าคนเก็บเงินสดโอนยอดรวมเข้าบัญชี (เช่น 600 บาท = 5 คน) ให้กด **💵 เงินสดรวม** ที่สลิปนั้น
- สลิปปิดเป็น `status: cash` ไม่ติ๊กให้ใคร · ให้ติ๊ก "สด" ให้คนที่จ่ายเงินสดเองในรอบ
- ผู้โอนนี้ถูกจำว่าเป็นคนเก็บเงินสด → ไม่ติ๊กอัตโนมัติอีก (ค่าตีของตัวเขาเองติ๊กมือผ่านปุ่ม ✅ ปกติ)
- **ไม่มีปุ่มยกเลิกในแอป** (ไม่ลบข้อมูล · ถ้ากดผิดให้แก้ที่ Firestore console)

## เตือนค้างจ่าย (GitHub Actions → `/api/remind`)

ทุก 30 นาที GitHub Actions เรียก `POST <URL>/api/remind` → bot อ่านรอบย้อนหลังและคนที่ยังไม่จ่าย
(ไม่นับคนที่ส่งสลิปรอตรวจอยู่) → เตือนตามขั้น (ส่งครั้งเดียวต่อวันต่อขั้น จองด้วยเอกสาร `slip_reminders/<วันที่>_<ขั้น>` · ถ้าวันเดียวมีหลายเอกสารรอบ จะส่งเฉพาะสรุปให้เจ้าของ)

ตั้งค่า:
1. Vercel env: `REMIND_SECRET` (สุ่มยาว ๆ) · `ADMIN_LINE_USER_ID` (LINE Developers → Basic settings → Your user ID
   และเจ้าของต้องเพิ่ม OA เป็นเพื่อน) · `LINE_GROUP_ID` (ตั้งไว้แล้ว) → Redeploy
2. GitHub repo → Settings → Secrets and variables → Actions: secret `REMIND_SECRET` (ค่าเดียวกับ Vercel)
   และ variable `REMIND_URL` (เช่น `https://badminton-slip-bot.vercel.app`) — ถ้ายังไม่ตั้ง workflow จะข้ามเฉย ๆ
3. ลองก่อน: Actions → slip-reminders → Run workflow (dry_run=1) → ดูชื่อที่จะเตือนใน Vercel Logs
   (ไม่ส่งจริง ไม่เขียน Firestore)

| ชื่อ (Vercel env) | ค่าเริ่มต้น | ความหมาย |
|---|---|---|
| `REMIND_SECRET` | — (ไม่ตั้ง = endpoint ปิด ตอบ 503) | รหัสผ่านของ endpoint |
| `ADMIN_LINE_USER_ID` | — | userId เจ้าของ (ไม่ตั้ง = ข้ามขั้น admin) |
| `REMIND_STAGES` | `g1,admin` | `g1` = ในกลุ่มหลังเลิกเล่น · `g2` = ในกลุ่มเช้าวันถัดไป (ปิดไว้ก่อน) · `admin` = สรุปส่วนตัวถึงเจ้าของ |
| `REMIND_DEFAULT_END` | `22:00` | เวลาเลิกเล่นสำรอง เมื่อโพสต์ลงชื่อไม่มีบรรทัด ⏰ เวลา (กรณีนี้ถ้า g1 ตกช่วง 22:00-08:00 จะเลื่อนเป็น 08:00) |
| `REMIND_AFTER_MIN` | `120` | g1 = เวลาเลิกเล่น + ค่านี้ (นาที) |
| `REMIND_MORNING_AT` | `09:00` | g2 = วันถัดไปเวลานี้ |
| `REMIND_ADMIN_AT` | `12:00` | admin = วันถัดไปเวลานี้ (ไม่เร็วกว่า g2) |
| `REMIND_LATE_MAX_MIN` | `360` | ขั้นที่เลยกำหนดเกินนี้ถือว่าพลาด ข้าม (กันเตือนรัวหลังระบบล่ม) |
| `REMIND_LOOKBACK_DAYS` | `3` | ย้อนดูรอบกี่วัน |
| `REMIND_DRY_RUN` | — | `1` = ไม่เขียน Firestore ไม่เรียก LINE |

ข้อควรรู้:
- **Log ของ GitHub Actions เป็น public** ในรีโปนี้ — endpoint จึงตอบเฉพาะ "จำนวน" ไม่มีชื่อ/ยอดเงิน · ชื่ออยู่ใน LINE และ Vercel Logs เท่านั้น
- **โควตาข้อความ LINE:** push เข้ากลุ่มนับเป็นจำนวนสมาชิกในกลุ่ม (30 คน × 1 ครั้ง × ~8 รอบ/เดือน = ~240 ข้อความ)
  แผนฟรีมีโควตาเดือนละไม่มาก (ตรวจที่ OA Manager → Usage) · ถ้าโควตาเหลือน้อยกว่าจำนวนสมาชิก bot จะไม่ส่งเข้ากลุ่ม
  แต่ส่งให้เจ้าของพร้อมข้อความให้คัดลอกไปโพสต์เอง · ข้อความถึงเจ้าของนับ 1 ข้อความ · การตอบสลิป (reply) ไม่กินโควตา
- GitHub ปิด schedule เองเมื่อ repo ไม่มีความเคลื่อนไหว 60 วัน (ต้องกด enable ใหม่ที่แท็บ Actions) · schedule ทำงานเฉพาะ branch `main`
  และอาจช้า 5–30 นาที (ทุกขั้นเป็น idempotent จึงไม่เป็นไร)
- ส่งแบบ at-most-once: ถ้า push ล้มเหลวหลังจองแล้ว จะไม่ลองใหม่ (ไม่ให้สแปมกลุ่ม) · เห็นผลใน `slip_reminders/*.result`

## 🔒 ยืนยันบิล

ปุ่มใต้ "ราคาที่จะแจ้ง": ล็อกราคา/คน หลังล็อกคนที่เพิ่มทีหลังจ่ายเท่าเดิม ส่วนเกินเข้ากองกลางผ่านสูตรเดิม
(ไม่มีการเขียนกองกลางเพิ่ม) · ถ้าต้นทุนขึ้นจนส่วนเกินติดลบ จะบันทึกเป็น 0 ส่วนที่ขาดไม่ถูกติดตาม · กดอีกครั้งเพื่อปลดล็อก

## ความปลอดภัย (เตรียมไว้ — ยังไม่เปิดใช้)

5.5.0 มีของเตรียมให้ **แต่ยังไม่เปลี่ยน Firestore rules** ทุกอย่างทำงานเหมือนเดิมจนกว่าเจ้าของจะทำตามขั้นตอนด้านล่าง
- `payment.html` login แบบ anonymous (ถ้าล้มเหลวก็ทำงานต่อ) · ท้ายหน้าต่างสลิปมี `เครื่องนี้: <uid>`
- bot ใช้ service account ได้ถ้าตั้ง `GOOGLE_SERVICE_ACCOUNT_JSON` (ไม่ตั้ง = ใช้ `FIREBASE_API_KEY` เหมือนเดิม · log `[fs] auth=sa|apikey`)
- ไฟล์ `firestore.rules` ที่ root ของ repo (ยังไม่ publish)

ข้อจำกัดที่ต้องรู้:
- anonymous auth **ไม่ได้กันคนตั้งใจ** (ใครก็เรียก `signInAnonymously` ด้วย apiKey สาธารณะได้) แค่กันการอ่านผ่าน REST ด้วย key อย่างเดียว
- การป้องกันจริงของ `slip_*` คือรายการ `app_admins/{uid}` (uid ผูกกับ storage ของเบราว์เซอร์หนึ่งตัว · ล้างข้อมูลเบราว์เซอร์/LINE in-app browser เสีย storage = ต้องลงทะเบียนเครื่องใหม่)
- `payment_sessions` (ชื่อเล่น) ยังอ่านได้โดยทุกคนที่ login anonymous · หน้า index/admin/pairing/randomize ยังเปิดสาธารณะ · `ADMIN_PIN` ใน source ไม่ใช่ความปลอดภัย
- ทางเลือกที่แรงกว่าในอนาคต: Firebase App Check · LINE Login + custom token · ให้ bot เก็บชื่อผู้โอนแบบปิดบางส่วน

ขั้นตอนของเจ้าของ (ตามลำดับ):
0. สำรองข้อมูลทุก collection ไป `backups/<timestamp>/` (ตามกฎใน CLAUDE.md) ตรวจจำนวน · ที่ Firestore → Rules **คัดลอกข้อความ rules ปัจจุบันเก็บไว้**
   (ดูว่ามีวันหมดอายุโหมดทดสอบ `request.time < timestamp.date(...)` หรือไม่ — ถึงวันนั้นทุกคนจะถูกล็อก)
1. Firebase console → Authentication → Get started → Sign-in method → **Anonymous → Enable** · Settings → Authorized domains ต้องมี `satirap.github.io`
2. Deploy v5.5.0 แล้วดู Authentication → Users ว่ามี anonymous users เข้ามา
3. ทุกเครื่องแอดมิน: เปิด payment.html → admin mode → เปิดหน้าต่างสลิป → จด `เครื่องนี้: <uid>` →
   ใน Firestore console สร้างเอกสาร `app_admins/<uid>` ใส่ field `label` (เช่น "มือถือเจ้าของ")
4. Google Cloud console (โปรเจกต์ badminton-642a3) → IAM & Admin → Service Accounts → สร้าง `slip-bot`
   → role **Cloud Datastore User** → Keys → Add key → JSON → วางทั้งก้อนใน Vercel env `GOOGLE_SERVICE_ACCOUNT_JSON`
   (ติ๊ก Sensitive) → Redeploy · **ลบไฟล์ที่ดาวน์โหลดทิ้ง** (service account ข้าม rules ได้ทั้งหมด เก็บไว้ที่ Vercel ที่เดียว)
5. ส่งสลิปทดสอบ ดู Vercel Logs ต้องเห็น `[fs] auth=sa` และ `stored` · รัน dry run ของ reminder
6. Firestore → Rules → วาง `firestore.rules` → ทดสอบใน **Rules Playground**:
   ไม่ login อ่าน `payment_sessions/x` ต้อง deny · anonymous ต้อง allow · anonymous ที่ไม่ใช่ admin อ่าน `slip_payments/x` ต้อง deny ·
   uid ที่อยู่ใน `app_admins` ต้อง allow → แล้วกด **Publish**
7. ตรวจ: เรียก REST ด้วย apiKey อย่างเดียวต้องได้ 403 · แอปใช้ได้ 2 เครื่อง · สลิปใหม่เข้ากล่อง · หน้า index/pairing ยังใช้ได้
8. ย้อนกลับ: วาง rules เดิมที่เก็บไว้ในขั้น 0

## ข้อจำกัดที่ควรรู้

- การติ๊กอัตโนมัติเกิดเมื่อมีเครื่องที่เปิด `payment.html` ใน **admin mode** อยู่
  ถ้าไม่มีใครเปิด สลิปจะรอไว้ แล้วจับคู่ทันทีที่แอดมินเปิดหน้า
- รอบแรก ๆ ระบบยังไม่รู้จักใคร แอดมินต้องเลือกชื่อเองก่อน 1 ครั้งต่อผู้โอน
- ถ้า API ตรวจสลิปล่ม/โควตาหมด สลิปยังถูกเก็บ แต่ขึ้นว่า "ยังไม่ได้ตรวจกับธนาคาร" และไม่ติ๊กเอง
- สลิปบางธนาคาร (BBL, SCB บางช่วง) ตรวจได้ช้ากว่าเวลาโอนไม่กี่นาที — จะเข้าเคสข้างบน
- สลิปโอนช้าจับคู่รอบเก่าได้ (ย้อนหลัง 60 วัน) ไม่มีข้อจำกัด 48 ชม. แล้ว · ติ๊กอัตโนมัติเฉพาะรอบที่เพิ่งจบไม่เกิน 3 วัน · ก่อนใช้จริงแนะนำให้ตรวจว่ารอบเก่า ๆ ที่จบแล้วมีคน "ค้าง" ค้างอยู่กี่คน (อาจจ่ายสดไปแล้วแต่ไม่ได้ติ๊ก)
- จนกว่าจะ publish `firestore.rules` Firestore ของโปรเจกต์นี้ยังเปิดอ่าน/เขียนได้โดยไม่ต้อง login ชื่อผู้โอนในสลิปจึงอ่านได้
  โดยคนที่รู้ project id เช่นเดียวกับข้อมูลรอบเก็บเงินเดิม (ดูหัวข้อ "ความปลอดภัย")
