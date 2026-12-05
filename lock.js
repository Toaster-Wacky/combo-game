/* ============================================================
   COMBI — ระบบปลดล็อกคาบเรียน + ปุ่มกลับหน้าหลัก
   ใช้ร่วมกันทุกไฟล์ ไม่แตะการตั้งค่า Firebase และไม่แตะข้อมูลผลการเล่น

   สถานะปลดล็อกเก็บเป็นเอกสารเดียวที่
       rooms/<รหัสห้อง>/results/zz-unlock
   โดยเก็บ "เลขคาบสูงสุดที่เปิด" ไว้ในฟิลด์ pts

   ทำไมถึงใช้ pts ไม่ใช่ฟิลด์ชื่อ open — เพราะ Security Rules ของโปรเจกต์นี้
   (ดู hasOnly() ในคู่มือตั้งค่า-Firebase.md) อนุญาตเฉพาะชื่อฟิลด์ 24 ชื่อ
   ของเอกสารผลการเล่น ถ้าใส่ชื่อฟิลด์นอกลิสต์จะโดน PERMISSION_DENIED
   วิธีนี้จึงใช้งานได้โดยไม่ต้องไปแก้ Rules ใน Firebase Console

   หน้าเกมใส่ไว้ก่อน </body> :
       <script>window.COMBI_CLASS = 2;</script>
       <script src="lock.js"></script>
   ============================================================ */
(function () {
  'use strict';

  var CFG = window.FB_CONFIG || {};
  var PROJECT = CFG.projectId || '';
  var APIKEY  = CFG.apiKey || '';
  var ROOM    = CFG.room || 'room1';
  var TOTAL   = 8;

  var K_CACHE  = 'combi-unlock-cache';
  var K_MANUAL = 'combi-unlock-manual';
  var K_PAIR   = 'combi-pair';   /* รหัสคู่ที่ใช้ล่าสุดในเครื่องนี้ ไว้เติมให้อัตโนมัติข้ามคาบ */

  function on() { return !!(PROJECT && APIKEY); }
  function seg(s) { return String(s).replace(/[^A-Za-z0-9_\-]/g, '-'); }
  function docUrl() {
    return 'https://firestore.googleapis.com/v1/projects/' + PROJECT +
           '/databases/(default)/documents/rooms/' + encodeURIComponent(seg(ROOM)) +
           '/results/zz-unlock?key=' + encodeURIComponent(APIKEY);
  }

  function readLS(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function writeLS(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  /* ---------- รหัสสำรองกรณีเน็ตล่ม ----------
     คำนวณจากรหัสห้อง + เลขคาบ จึงได้เลขเดียวกันทั้งฝั่งครูและฝั่งนักเรียน
     โดยไม่ต้องต่อเน็ต และแต่ละห้องได้รหัสไม่ซ้ำกัน */
  function codeFor(n) {
    var s = String(ROOM) + '|' + String(n) + '|combi';
    var h = 2166136261 >>> 0;               /* FNV-1a */
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    /* คลุกให้กระจาย ไม่งั้นคาบที่ติดกันจะได้รหัสใกล้กันจนเดาต่อได้ */
    h ^= h >>> 15; h = Math.imul(h, 2246822507) >>> 0;
    h ^= h >>> 13; h = Math.imul(h, 3266489909) >>> 0;
    h = (h ^ (h >>> 16)) >>> 0;
    return String(1000 + (h % 9000));
  }

  function manualSet() {
    var raw = readLS(K_MANUAL) || '';
    var out = {};
    raw.split(',').forEach(function (x) { if (x) out[x] = 1; });
    return out;
  }
  function addManual(n) {
    var m = manualSet(); m[String(n)] = 1;
    writeLS(K_MANUAL, Object.keys(m).join(','));
  }
  function tryCode(n, code) {
    if (String(code).trim() !== codeFor(n)) return false;
    addManual(n); return true;
  }

  function cachedOpen() {
    var v = parseInt(readLS(K_CACHE), 10);
    return (v >= 1 && v <= TOTAL) ? v : null;
  }

  /* อ่านสถานะจากคลาวด์ ถ้าอ่านไม่ได้ให้ใช้ค่าที่จำไว้ล่าสุด
     ถ้าไม่เคยมีเลย เปิดให้คาบ 1 ไว้ก่อน เพื่อให้เริ่มเรียนได้เสมอ */
  function fetchOpen() {
    if (!on()) return Promise.resolve({ open: TOTAL, src: 'nofb' });
    return fetch(docUrl(), { cache: 'no-store' })
      .then(function (r) {
        if (r.status === 404) return { fields: {} };
        if (!r.ok) throw new Error('http ' + r.status);
        return r.json();
      })
      .then(function (j) {
        var f = (j && j.fields && j.fields.pts) || null;
        var v = f ? parseInt(f.integerValue || f.stringValue || f.doubleValue, 10) : 1;
        if (!(v >= 1 && v <= TOTAL)) v = 1;
        writeLS(K_CACHE, String(v));
        return { open: v, src: 'net' };
      })
      .catch(function () {
        var c = cachedOpen();
        return { open: c == null ? 1 : c, src: c == null ? 'default' : 'cache' };
      });
  }

  /* ฝั่งครูเท่านั้น — ตั้งว่าเปิดถึงคาบไหน
     ส่งเฉพาะชื่อฟิลด์ที่ Security Rules อนุญาต ห้ามเพิ่มชื่อใหม่
     ฟิลด์ level, miss, titles, conf ต้องมีเสมอ เพราะกฎตรวจชนิดของมันทุกครั้ง */
  function setOpen(n) {
    if (!on()) return Promise.reject(new Error('ยังไม่ได้ตั้งค่า Firebase'));
    n = Math.max(1, Math.min(TOTAL, parseInt(n, 10) || 1));
    var S = function (v) { return { stringValue: String(v) }; };
    var I = function (v) { return { integerValue: String(v) }; };
    var body = {
      fields: {
        room:   S(seg(ROOM)),      /* กฎบังคับว่า room ต้องตรงกับชื่อโฟลเดอร์ห้อง */
        cls:    S('0'),            /* '0' เพื่อไม่ให้โผล่ตอนครูกรองดูรายคาบ */
        group:  S('ZZ-UNLOCK'),    /* จอครูใช้ค่านี้กรองเอกสารออกจากตารางผล */
        level:  S('unlock'),
        pts:    I(n),              /* <-- เลขคาบสูงสุดที่เปิด */
        max:    I(0),
        pct:    I(0),
        miss:   { mapValue: { fields: {} } },
        titles: { mapValue: { fields: {} } },
        conf:   { arrayValue: { values: [] } },
        ts:     S(new Date().toISOString())
      }
    };
    return fetch(docUrl(), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { throw new Error(t.slice(0, 300)); });
      writeLS(K_CACHE, String(n));
      return n;
    });
  }

  function allowed(n, open) {
    if (n <= 1) return true;                 /* คาบแรกเปิดเสมอ */
    if (n <= open) return true;
    return !!manualSet()[String(n)];
  }

  window.CombiLock = {
    TOTAL: TOTAL,
    room: ROOM,
    on: on,
    codeFor: codeFor,
    tryCode: tryCode,
    fetchOpen: fetchOpen,
    setOpen: setOpen,
    cachedOpen: cachedOpen,
    allowed: allowed
  };

  /* ============================================================
     ส่วนที่ทำงานเฉพาะในหน้าเกม (ต้องประกาศ window.COMBI_CLASS ไว้ก่อน)
     ============================================================ */
  var ME = parseInt(window.COMBI_CLASS, 10);
  if (!(ME >= 1 && ME <= TOTAL)) return;

  var CSS =
  /* ภาพพื้นหลังของหน้าเกม ตรึงไว้กับจอ ใช้ไฟล์เดียวกับปกหน้าแรก
     ม่านกระดาษคลุมค่อนข้างทึบ เพราะหน้าเกมมีตัวหนังสือและการ์ดหนาแน่น */
  '.cb-bg{position:fixed;inset:0;z-index:-2;' +
    'background:url("kv.jpg?v=1") center 16%/cover no-repeat}' +
  '.cb-bg::after{content:"";position:absolute;inset:0;background:rgba(243,240,232,.26)}' +
  /* ม่านเดิมของเกมโปร่งลง ไม่งั้นซ้อนสองชั้นจนภาพหาย */
  'body::before{background:transparent !important}' +
  /* แผ่นรองใต้คอลัมน์เกม ให้หัวข้อที่ไม่มีพื้นของตัวเองยังอ่านออก
     ภาพพื้นหลังยังเห็นได้รอบ ๆ และทะลุแผ่นขึ้นมาบาง ๆ */
  '.app{position:relative}' +
  '.app::before{content:"";position:absolute;z-index:-1;inset:0 -10px;' +
    'border-radius:18px;background:rgba(247,244,236,.5)}' +
  '@media(max-width:820px){.app::before{inset:0 -14px;border-radius:0}}' +
  /* ป้ายหัวข้อย่อยเดิมไม่มีพื้น พอภาพชัดขึ้นต้องใส่พื้นให้ ไม่งั้นอ่านไม่ออก */
  '.sec{display:inline-block;background:rgba(255,255,255,.9);border:1px solid rgba(21,23,28,.1);' +
    'border-radius:999px;padding:5px 13px;color:#5d5a52 !important}' +
  /* ชิปขั้นตอนด้านบนและแถบคะแนนให้ทึบขึ้น */
  '.chip{background:rgba(255,255,255,.9) !important;border-color:rgba(21,23,28,.14) !important}' +
  '.hud{background:rgba(247,244,236,.94) !important}' +
  /* แสงรองนวล ๆ ใต้หัวเรื่องของคาบ ให้ตัวหนังสืออ่านชัดแล้วค่อยจางลงกลืนกับภาพ */
  '.hero{position:relative;z-index:0}' +
  '.hero::before{content:"";position:absolute;inset:-18px -24px;z-index:-1;' +
    'background:radial-gradient(68% 108% at 50% 48%,rgba(247,244,236,.95) 0%,' +
    'rgba(247,244,236,.78) 48%,rgba(247,244,236,0) 100%)}' +
  '.cb-bar{position:fixed;top:0;left:0;right:0;z-index:9000;display:flex;align-items:center;' +
    'gap:10px;padding:7px 12px;background:rgba(242,239,230,.94);' +
    'backdrop-filter:saturate(1.4) blur(10px);-webkit-backdrop-filter:saturate(1.4) blur(10px);' +
    'border-bottom:1px solid #dcd6c7}' +
  '.cb-back{display:inline-flex;align-items:center;gap:7px;background:#15171c;color:#fbfaf7;' +
    'text-decoration:none;font:600 13px/1 Sarabun,sans-serif;padding:9px 14px;border-radius:999px;' +
    'border:0;cursor:pointer}' +
  '.cb-back:active{transform:scale(.97)}' +
  '.cb-ep{font:700 11px/1 "Space Grotesk",sans-serif;letter-spacing:1.4px;color:#7c796f;' +
    'text-transform:uppercase;white-space:nowrap}' +
  /* ป้ายรหัสคู่ แตะเพื่อเปลี่ยนได้ตลอดเวลา */
  '.cb-pair{margin-left:auto;display:inline-flex;align-items:center;gap:7px;cursor:pointer;' +
    'border:1.5px solid #cfc9bb;background:#fbfaf7;color:#15171c;border-radius:999px;' +
    'padding:7px 14px;font:600 13px/1 Sarabun,sans-serif;white-space:nowrap}' +
  '.cb-pair b{font-family:"Space Grotesk",sans-serif;letter-spacing:.6px}' +
  '.cb-pair:active{transform:scale(.97)}' +
  '.cb-pair.need{border-color:#d7263d;color:#d7263d;background:rgba(215,38,61,.07)}' +
  '@media(max-width:430px){.cb-ep{display:none}.cb-pair{padding:7px 11px;font-size:12.5px}' +
    '.cb-back{padding:9px 12px;font-size:12.5px}}' +
  'body{padding-top:48px}' +
  /* กล่องของเกมต้องซ้อนทับแถบบน ไม่งั้นแถบจะลอยอยู่หน้ากล่อง */
  '.mask{z-index:9100 !important}' +
  /* แถบคะแนนของเกมเป็น sticky top:0 ต้องเลื่อนลงมาไม่ให้ซ้อนใต้แถบกลับหน้าหลัก */
  '.hud{top:48px !important}' +
  '.cb-gate{position:fixed;inset:0;z-index:9500;background:#f2efe6;color:#16181d;' +
    'display:flex;align-items:center;justify-content:center;padding:24px;' +
    'font-family:Sarabun,sans-serif;overflow:auto}' +
  '.cb-card{max-width:430px;width:100%;text-align:center}' +
  '.cb-tag{font:700 11px/1 "Space Grotesk",sans-serif;letter-spacing:2.4px;color:#d7263d;' +
    'text-transform:uppercase}' +
  '.cb-h{font-size:27px;font-weight:700;margin:12px 0 8px;line-height:1.3}' +
  '.cb-p{font-size:14.5px;color:#5d5a52;line-height:1.75;margin-bottom:22px}' +
  '.cb-in{display:flex;gap:8px;justify-content:center;margin-bottom:12px}' +
  '.cb-in input{flex:0 1 160px;padding:12px 14px;border:1.5px solid #cfc9bb;border-radius:11px;' +
    'font:600 16px/1 "Space Grotesk",sans-serif;text-align:center;letter-spacing:3px;' +
    'background:#fff;color:#16181d}' +
  '.cb-in input:focus{outline:0;border-color:#d7263d}' +
  '.cb-in button{padding:12px 20px;border:0;border-radius:11px;background:#16181d;color:#fff;' +
    'font:700 14px/1 Sarabun,sans-serif;cursor:pointer}' +
  '.cb-home{display:inline-block;margin-top:6px;color:#5d5a52;font-size:13.5px;' +
    'border-bottom:1px solid #cfc9bb;text-decoration:none;padding-bottom:2px}' +
  '.cb-err{color:#d7263d;font-size:13px;min-height:19px;margin-bottom:6px}';

  function addCSS() {
    var s = document.createElement('style');
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function addBg() {
    var g = document.createElement('div');
    g.className = 'cb-bg';
    g.setAttribute('aria-hidden', 'true');
    document.body.insertBefore(g, document.body.firstChild);
  }

  function addBar() {
    var b = document.createElement('div');
    b.className = 'cb-bar';
    b.innerHTML =
      '<a class="cb-back" href="index.html">' +
        '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
        'stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg>กลับหน้าหลัก</a>' +
      '<span class="cb-ep">Episode ' + (ME < 10 ? '0' + ME : ME) + '</span>' +
      '<button class="cb-pair need" id="cb-pair" type="button" title="แตะเพื่อใส่หรือเปลี่ยนรหัสคู่">' +
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
        'stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>' +
        '<path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>' +
        '<span id="cb-pair-t">ใส่รหัสคู่</span></button>';
    document.body.insertBefore(b, document.body.firstChild);
    document.getElementById('cb-pair').addEventListener('click', askPair);
  }

  /* ---------- รหัสคู่ ----------
     เกมเดิมจะถามรหัสเฉพาะตอนที่ยังไม่เคยใส่ ทำให้เครื่องที่ใช้ร่วมกัน
     คู่ถัดไปถูกบันทึกเป็นรหัสของคู่ก่อนหน้าโดยไม่รู้ตัว
     จึงบังคับให้ถามทุกครั้งที่เข้าเล่น และโชว์รหัสที่ใช้อยู่ค้างไว้บนแถบบน */
  function pairNow() {
    var S = window.S;
    if (!S) return '';
    var a = S.seat1 || '', b = S.seat2 || '';
    return (a && b) ? (a + '-' + b) : (a || b || '');
  }

  function askPair() {
    if (typeof window.openMask !== 'function') return;
    if (!document.getElementById('m-start')) return;
    var s1 = document.getElementById('st-1');
    var s2 = document.getElementById('st-2');
    var S = window.S;
    var last = (readLS(K_PAIR) || '').split('-');
    if (s1 && !s1.value) s1.value = (S && S.seat1) || last[0] || '';
    if (s2 && !s2.value) s2.value = (S && S.seat2) || last[1] || '';
    window.openMask('m-start');
    setTimeout(function () { if (s1) { s1.focus(); s1.select(); } }, 130);
  }

  function syncPair() {
    var el = document.getElementById('cb-pair');
    var t  = document.getElementById('cb-pair-t');
    if (!el || !t) return;
    var p = pairNow();
    if (p) {
      t.innerHTML = 'คู่ <b>' + p + '</b>';
      el.classList.remove('need');
      writeLS(K_PAIR, p);
    } else {
      t.textContent = 'ใส่รหัสคู่';
      el.classList.add('need');
    }
  }

  function showGate() {
    if (document.getElementById('cb-gate')) return;
    var g = document.createElement('div');
    g.className = 'cb-gate';
    g.id = 'cb-gate';
    g.innerHTML =
      '<div class="cb-card">' +
        '<div class="cb-tag">Locked</div>' +
        '<div class="cb-h">คาบนี้ยังไม่เปิด</div>' +
        '<div class="cb-p">ครูจะเปิดคาบ ' + ME + ' ให้ตอนเริ่มเรียนในห้อง<br>' +
          'ระหว่างนี้ย้อนกลับไปเล่นคาบก่อนหน้าได้ตามปกติ</div>' +
        '<div class="cb-err" id="cb-err"></div>' +
        '<div class="cb-in">' +
          '<input id="cb-code" inputmode="numeric" maxlength="4" placeholder="รหัส 4 หลัก" ' +
          'autocomplete="off" aria-label="รหัสปลดล็อกจากครู">' +
          '<button id="cb-go" type="button">ปลดล็อก</button>' +
        '</div>' +
        '<a class="cb-home" href="index.html">กลับไปหน้าเลือกคาบ</a>' +
      '</div>';
    document.body.appendChild(g);

    var inp = g.querySelector('#cb-code');
    var err = g.querySelector('#cb-err');
    function go() {
      if (tryCode(ME, inp.value)) { location.reload(); return; }
      err.textContent = 'รหัสไม่ถูกต้อง ลองถามครูอีกครั้ง';
      inp.value = ''; inp.focus();
    }
    g.querySelector('#cb-go').addEventListener('click', go);
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
    setTimeout(function () { inp.focus(); }, 120);
  }

  function hideGate() {
    var g = document.getElementById('cb-gate');
    if (g) g.parentNode.removeChild(g);
  }

  function boot() {
    addCSS();
    addBg();
    addBar();
    /* กันไว้ก่อนด้วยค่าที่จำได้ แล้วค่อยแก้ให้ตรงเมื่อได้ค่าจริงจากคลาวด์ */
    var c = cachedOpen();
    if (!allowed(ME, c == null ? 1 : c)) showGate();

    syncPair();
    setInterval(syncPair, 1000);

    fetchOpen().then(function (st) {
      if (allowed(ME, st.open)) {
        hideGate();
        /* ถามรหัสคู่ทุกครั้งที่เข้าเล่น หน่วงไว้ให้เกมตั้งค่าตัวเองเสร็จก่อน */
        setTimeout(function () {
          if (!document.getElementById('cb-gate')) askPair();
        }, 520);
      } else {
        showGate();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
