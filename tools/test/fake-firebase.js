/* Fake Firebase compat SDK สำหรับเทสต์ payment.html — อยู่ในหน่วยความจำทั้งหมด ไม่มี network
 * ใช้ร่วมกันทั้ง app / firestore / auth (โหลดซ้ำได้ ไม่พัง)
 * ตั้งค่าผ่านตัวแปร window ก่อนโหลดหน้า:
 *   __FAKE_DB        { collection: { docId: data } }  (วันที่ใส่เป็น {__ts: ms})
 *   __FAKE_USER      {uid,email} | null  (ผู้ใช้ที่ login ค้างตอนโหลด)
 *   __FAKE_CLAIMS    { uid: { lname, lpic } }  (claim ใน ID token)
 *   signInWithCustomToken(t)  → t ต้องขึ้นต้น 'fake-custom:' ตามด้วย uid
 *   __FAKE_DENY_WRITES ['collection']  → เขียนแล้ว permission-denied · __FAKE_DENY_GET ['collection/id']
 *   __FAKE_ERRORS    { collection: 'permission-denied' }  → onSnapshot ของ collection นั้น error
 * ทุกการอ่านอยู่ที่ window.__reads · การเรียก auth นับที่ window.__authCalls
 * ทุกการเขียนถูกบันทึกที่ window.__writes = [{op, path, data}] (op: set|update|add|delete|tx.update|tx.set)
 * batch: ลง log ทีละรายการพร้อม batch: <n> · path ของ subcollection = 'payment_sessions/<id>/ledger/<eid>' (seed ใช้ key 'payment_sessions/<id>/ledger')
 */
(function(){
  if(window.firebase && window.firebase.__fake) return;
  const DB = {};                                   // path(collection) -> Map(id -> data)
  const listeners = [];                            // {fn}
  window.__writes = [];
  window.__reads = [];
  window.__authCalls = { custom: 0, signOut: 0 };
  const denied = () => Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
  // deny ได้ทั้ง path เต็มของ collection, ช่วงแรก หรือช่วงสุดท้าย (เช่น 'payment_sessions' ครอบ ledger ด้วย)
  const checkWrite = cname => {
    const deny = window.__FAKE_DENY_WRITES || [], seg = cname.split('/');
    if([cname, seg[0], seg[seg.length - 1]].some(x => deny.includes(x))) throw denied();
  };
  let batchNo = 0;
  const read = (kind, path, extra) => window.__reads.push({ kind, path, ...(extra || {}) });
  let autoId = 0;

  class Ts {
    constructor(ms){ this._ms = ms; }
    toDate(){ return new Date(this._ms); }
    toMillis(){ return this._ms; }
  }
  const isObj = v => v && typeof v === 'object';
  const plainIn = v => {                           // เก็บลง store: Date/Ts/{__ts} -> Date
    if(v instanceof Date) return new Date(v.getTime());
    if(v instanceof Ts) return new Date(v._ms);
    if(Array.isArray(v)) return v.map(plainIn);
    if(isObj(v)){
      if('__ts' in v && Object.keys(v).length === 1) return new Date(v.__ts);
      if(v.__fv) return v;
      const o = {}; for(const k of Object.keys(v)) o[k] = plainIn(v[k]); return o;
    }
    return v;
  };
  const readOut = v => {                           // อ่านออก: Date -> Ts
    if(v instanceof Date) return new Ts(v.getTime());
    if(Array.isArray(v)) return v.map(readOut);
    if(isObj(v)){ const o = {}; for(const k of Object.keys(v)) o[k] = readOut(v[k]); return o; }
    return v;
  };
  const logShape = v => {
    if(v instanceof Date) return { __ts: v.getTime() };
    if(Array.isArray(v)) return v.map(logShape);
    if(isObj(v)){
      if(v.__fv === 'arrayUnion') return { __arrayUnion: logShape(v.values) };
      if(v.__fv === 'serverTimestamp') return { __serverTs: true };
      if(v.__fv === 'delete') return { __delete: true };
      const o = {}; for(const k of Object.keys(v)) o[k] = logShape(v[k]); return o;
    }
    return v;
  };
  const log = (op, path, data, extra) => window.__writes.push({ op, path, data: logShape(data === undefined ? null : data), ...(extra || {}) });

  const col = name => (DB[name] || (DB[name] = new Map()));
  for(const [c, docs] of Object.entries(window.__FAKE_DB || {}))
    for(const [id, d] of Object.entries(docs)) col(c).set(id, plainIn(d));

  const applyValue = (old, v) => {
    if(isObj(v) && v.__fv === 'serverTimestamp') return new Date();
    if(isObj(v) && v.__fv === 'arrayUnion'){
      const base = Array.isArray(old) ? old.slice() : [];
      v.values.forEach(x => { if(!base.some(y => JSON.stringify(y) === JSON.stringify(x))) base.push(x); });
      return base;
    }
    return plainIn(v);
  };
  const mergeInto = (cur, data) => { const o = { ...cur }; for(const k of Object.keys(data)){
    if(isObj(data[k]) && data[k].__fv === 'delete') delete o[k]; else o[k] = applyValue(o[k], data[k]);
  } return o; };

  const notify = () => setTimeout(() => listeners.slice().forEach(l => l.fire()), 0);

  const snapDoc = (cname, id) => {
    const has = col(cname).has(id);
    const data = has ? readOut(col(cname).get(id)) : undefined;
    return { id, exists: has, data: () => data,
      ref: docRef(cname, id), metadata: { hasPendingWrites: false, fromCache: false } };
  };
  const mkSnap = docs => ({ docs, empty: docs.length === 0, size: docs.length, forEach: f => docs.forEach(f),
    metadata: { hasPendingWrites: false, fromCache: false }, docChanges: () => [] });

  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const val = v => (v instanceof Date ? v.getTime() : v);
  function runQuery(cname, q){
    let rows = [...col(cname).entries()];
    for(const [f, op, v] of q.wheres){
      rows = rows.filter(([, d]) => {
        const x = val(d[f]), y = val(plainIn(v));
        return op === '==' ? JSON.stringify(x) === JSON.stringify(y) : op === '>=' ? x >= y : op === '<=' ? x <= y
          : op === '>' ? x > y : op === '<' ? x < y : op === '!=' ? x !== y : false;
      });
    }
    for(const [f, dir] of q.orders.slice().reverse()) rows.sort((a, b) => cmp(val(a[1][f]), val(b[1][f])) * (dir === 'desc' ? -1 : 1));
    if(q.lim) rows = rows.slice(0, q.lim);
    return mkSnap(rows.map(([id]) => snapDoc(cname, id)));
  }
  function errFor(cname){ return (window.__FAKE_ERRORS || {})[cname]; }
  function subscribe(cname, produce, next, error){
    const l = { fire(){ const e = errFor(cname); if(e){ if(error) error({ code: e, message: e }); return; } next(produce()); } };
    listeners.push(l);
    setTimeout(() => l.fire(), 0);
    return () => { const i = listeners.indexOf(l); if(i >= 0) listeners.splice(i, 1); };
  }

  function query(cname, q){
    return {
      where: (f, op, v) => query(cname, { ...q, wheres: [...q.wheres, [f, op, v]] }),
      orderBy: (f, dir) => query(cname, { ...q, orders: [...q.orders, [f, dir || 'asc']] }),
      limit: n => query(cname, { ...q, lim: n }),
      get: async () => { read('query', cname, q); const e = errFor(cname); if(e){ const x = new Error(e); x.code = e; throw x; } return runQuery(cname, q); },
      onSnapshot: (next, error) => { read('listen', cname, q); return subscribe(cname, () => runQuery(cname, q), next, error); },
    };
  }
  function collectionRef(cname){
    return { ...query(cname, { wheres: [], orders: [], lim: 0 }),
      doc: id => docRef(cname, id || ('auto' + (++autoId)).padEnd(20, '0').slice(0, 20)),
      add: async data => { checkWrite(cname); const id = 'auto' + (++autoId); col(cname).set(id, mergeInto({}, data)); log('add', `${cname}/${id}`, data); notify(); return docRef(cname, id); } };
  }
  function docRef(cname, id){
    const path = `${cname}/${id}`;
    return {
      id, path, parent: { id: cname },
      collection: sub => collectionRef(`${path}/${sub}`),
      get: async () => { read('get', path); if((window.__FAKE_DENY_GET || []).includes(path)) throw denied(); return snapDoc(cname, id); },
      set: async (data, opts) => {
        checkWrite(cname);
        const cur = opts && opts.merge ? (col(cname).get(id) || {}) : {};
        col(cname).set(id, mergeInto(cur, data)); log('set', path, data, { merge: !!(opts && opts.merge) }); notify();
      },
      update: async data => {
        checkWrite(cname);
        if(!col(cname).has(id)) throw Object.assign(new Error('not-found'), { code: 'not-found' });
        col(cname).set(id, mergeInto(col(cname).get(id), data)); log('update', path, data); notify();
      },
      delete: async () => { checkWrite(cname); col(cname).delete(id); log('delete', path, null); notify(); },
      onSnapshot: (next, error) => { read('listen', path); return subscribe(cname, () => snapDoc(cname, id), next, error); },
    };
  }
  // ledger เป็น create-only เหมือน rules: set ทับเอกสารเดิม = ปฏิเสธ
  const checkCreateOnly = ref => { const [c, id] = splitPath(ref.path); if(c.endsWith('/ledger') && col(c).has(id)) throw denied(); };
  /** เขียนเป็นชุดแบบ atomic (ตรวจทุกอย่างก่อน แล้วค่อยลงจริง) · ใช้ทั้ง batch และ transaction */
  function applyAll(pending, prefix, extra){
    for(const [op, ref] of pending){
      const [c, id] = splitPath(ref.path);
      checkWrite(c);
      if(op === 'update' && !col(c).has(id)) throw Object.assign(new Error('not-found'), { code: 'not-found' });
      if(op === 'set') checkCreateOnly(ref);
    }
    for(const [op, ref, data, opts] of pending){
      const [c, id] = splitPath(ref.path);
      const merge = !!(opts && opts.merge);
      col(c).set(id, mergeInto(op === 'update' || merge ? (col(c).get(id) || {}) : {}, data));
      log(prefix + op, ref.path, data, extra(merge));
    }
  }
  const splitPath = p => { const i = p.lastIndexOf('/'); return [p.slice(0, i), p.slice(i + 1)]; };

  const firestore = () => ({
    collection: collectionRef,
    doc: p => { const [c, id] = splitPath(p); return docRef(c, id); },
    batch: () => {
      const pending = [];
      return {
        set: (ref, data, opts) => { pending.push(['set', ref, data, opts]); },
        update: (ref, data) => { pending.push(['update', ref, data]); },
        commit: async () => { window.__batchTries = (window.__batchTries || 0) + 1; const n = ++batchNo; applyAll(pending, '', merge => ({ merge, batch: n })); notify(); },
      };
    },
    runTransaction: async fn => {
      const pending = [];
      const tx = {
        get: async ref => { const [c, id] = splitPath(ref.path); return snapDoc(c, id); },
        update: (ref, data) => { pending.push(['update', ref, data]); },
        set: (ref, data, opts) => { pending.push(['set', ref, data, opts]); },
      };
      const out = await fn(tx);
      applyAll(pending, 'tx.', () => ({}));
      notify();
      return out;
    },
  });
  firestore.FieldValue = { arrayUnion: (...values) => ({ __fv: 'arrayUnion', values: values.map(plainIn) }),
    serverTimestamp: () => ({ __fv: 'serverTimestamp' }), delete: () => ({ __fv: 'delete' }) };
  firestore.Timestamp = { fromDate: d => new Ts(d.getTime()), now: () => new Ts(Date.now()) };

  // claim จาก token ปลอม: __FAKE_CLAIMS = { uid: { lname, lpic } }
  const withToken = u => u && Object.assign(u, { getIdTokenResult: async () => ({ claims: { ...((window.__FAKE_CLAIMS || {})[u.uid] || {}) } }) });
  let fireUser = withToken(window.__FAKE_USER ? { ...window.__FAKE_USER } : null);
  const authListeners = [];
  const authNotify = () => setTimeout(() => authListeners.forEach(cb => cb(fireUser)), 0);
  const authObj = {
    get currentUser(){ return fireUser; },
    onAuthStateChanged: cb => { authListeners.push(cb); setTimeout(() => cb(fireUser), 0); return () => {}; },
    signInWithCustomToken: async token => {
      window.__authCalls.custom++;
      if(!String(token).startsWith('fake-custom:')) throw Object.assign(new Error('bad token'), { code: 'auth/invalid-custom-token' });
      fireUser = withToken({ uid: token.slice(12) }); authNotify();
      return { user: fireUser };
    },
    signOut: async () => { window.__authCalls.signOut++; fireUser = null; authNotify(); },
  };
  authObj.setPersistence = async p => { window.__persistence = p; };
  const auth = () => authObj;
  auth.Auth = { Persistence: { LOCAL: 'local', SESSION: 'session', NONE: 'none' } };

  window.firebase = { __fake: true, initializeApp: () => ({}), firestore, auth, apps: [{}] };
  window.__fakeDb = { get: (c, id) => { const d = col(c).get(id); return d === undefined ? undefined : JSON.parse(JSON.stringify(logShape(d))); } };
})();
