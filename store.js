/* ==========================================================================
   store.js — عهدة (cash advance register)
   Everything is on the device. No network calls anywhere in this app.
   ========================================================================== */
(function (global) {
  'use strict';

  var K = {
    adv: 'ohda_advances_v1',
    set: 'ohda_settings_v1',
    log: 'ohda_log_v1'
  };

  var DEFAULT_CATEGORIES = ['خامات', 'مستلزمات', 'نقل', 'تشغيل', 'صيانة', 'أدوات', 'بوفيه', 'أخرى'];

  var DEFAULT_SETTINGS = {
    companyName: '',
    footerNote: '',
    customCategories: []
  };

  var DB = {
    advances: [],
    settings: Object.assign({}, DEFAULT_SETTINGS)
  };

  var listeners = [];

  /* ---------- utilities ---------- */

  function uid(prefix) {
    return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function nowISO() { return new Date().toISOString(); }

  /* Sync hooks. The store does not know what sync does; it only says that a
     row changed, so sync.js can queue it. With no account these are no-ops
     and the app behaves exactly as before. */
  function touch(kind, id, op) {
    if (global.Sync && global.Sync.enqueue) global.Sync.enqueue(kind, id, op || 'upsert');
    var label = '';
    if (kind === 'advance') {
      var a = advanceById(id);
      label = a ? ('عهدة رقم ' + a.no) : 'عهدة';
    } else if (kind === 'purchase') {
      var hit = null;
      DB.advances.forEach(function (adv) {
        (adv.purchases || []).forEach(function (p) { if (p.id === id) hit = p; });
      });
      label = hit ? hit.name : 'صنف';
    } else {
      label = 'مبلغ مضاف';
    }
    logEvent(op === 'delete' ? 'حذف' : 'حفظ', kind, label);
  }

  /* A plain, append-only list of what changed and when, for the change-log
     screen. It lives on the device; it is not synced. */
  function logEvent(action, kind, label) {
    var list = readJSON(K.log, []);
    if (!Array.isArray(list)) list = [];
    list.unshift({ at: nowISO(), action: action, kind: kind, label: String(label || '') });
    writeJSON(K.log, list.slice(0, 300));
  }

  function logEntries() {
    var list = readJSON(K.log, []);
    return Array.isArray(list) ? list : [];
  }

  function tomb(kind, id, serverId) {
    if (global.Sync && global.Sync.addTombstone) global.Sync.addTombstone(kind, id, serverId);
  }

  function queueAll() {
    DB.advances.forEach(function (a) {
      touch('advance', a.id, 'upsert');
      (a.purchases || []).forEach(function (p) { touch('purchase', p.id, 'upsert'); });
    });
  }

  function num(v, fallback) {
    if (v === '' || v === null || v === undefined) return fallback === undefined ? 0 : fallback;
    var n = Number(String(v).replace(/[٠-٩]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'.indexOf(d); }).replace(/[^\d.\-]/g, ''));
    return isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
  }

  function str(v) { return String(v == null ? '' : v).trim(); }

  function readJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      return parsed == null ? fallback : parsed;
    } catch (e) { return fallback; }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return { ok: true };
    } catch (e) { return { ok: false, quota: true }; }
  }

  function load() {
    var advs = readJSON(K.adv, []);
    var sets = readJSON(K.set, {});

    DB.advances = Array.isArray(advs) ? advs : [];
    DB.settings = Object.assign({}, DEFAULT_SETTINGS, sets || {});
    if (!Array.isArray(DB.settings.customCategories)) DB.settings.customCategories = [];

    DB.advances.forEach(function (a) {
      a.no = str(a.no);
      a.amount = num(a.amount, 0);
      a.recipient = str(a.recipient);
      a.project = str(a.project);
      a.openedAt = a.openedAt || nowISO();
      a.closedAt = a.closedAt || null;
      a.topups = Array.isArray(a.topups) ? a.topups : [];
      a.topups.forEach(function (t) {
        t.amount = num(t.amount, 0);
        t.at = t.at || nowISO();
        t.note = str(t.note);
      });
      a.closedBy = a.closedBy || null;
      a.holder = str(a.holder);
      a.approver = str(a.approver);
      a.purchases = Array.isArray(a.purchases) ? a.purchases : [];
      a.purchases.forEach(function (p) {
        p.name = str(p.name);
        p.price = num(p.price, 0);
        p.category = str(p.category) || 'أخرى';
        p.createdAt = p.createdAt || nowISO();
        p.photo = p.photo || null;
        p.approvalState = p.approvalState || null;
        p.approvedBy = p.approvedBy || null;
        p.approvedAt = p.approvedAt || null;
        p.approvalNote = p.approvalNote || null;
      });
    });
    return DB;
  }

  function save() {
    var res = writeJSON(K.adv, DB.advances);
    if (!res.ok) return res;
    res = writeJSON(K.set, DB.settings);
    if (!res.ok) return res;
    emit();
    return { ok: true };
  }

  function onChange(fn) { listeners.push(fn); }
  function emit() {
    listeners.forEach(function (fn) {
      try { fn(); } catch (e) { /* keep the other listeners alive */ }
    });
  }

  /* ---------- queries ---------- */

  function advanceById(id) {
    for (var i = 0; i < DB.advances.length; i++) if (DB.advances[i].id === id) return DB.advances[i];
    return null;
  }

  function isClosed(a) { return !!a.closedAt; }

  /* What the advance actually holds: the amount it was opened with plus every
     top-up added later. Derived, never stored, so two devices cannot disagree. */
  function advanceTotal(advance) {
    var base = num(advance.amount, 0);
    var added = (advance.topups || []).reduce(function (s, t) { return s + num(t.amount, 0); }, 0);
    return base + added;
  }

  function topupTotal(advance) {
    return (advance.topups || []).reduce(function (s, t) { return s + num(t.amount, 0); }, 0);
  }

  function fmtNum(v) {
    var n = num(v, 0);
    return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  function spent(advance) {
    return (advance.purchases || []).reduce(function (s, p) { return s + num(p.price, 0); }, 0);
  }

  function remaining(advance) {
    return advanceTotal(advance) - spent(advance);
  }

  function percentUsed(advance) {
    var amt = advanceTotal(advance);
    if (amt <= 0) return 0;
    return (spent(advance) / amt) * 100;
  }

  function categoryTotals(advance) {
    var map = {};
    var order = [];
    (advance.purchases || []).forEach(function (p) {
      var c = str(p.category) || 'أخرى';
      if (!map[c]) { map[c] = 0; order.push(c); }
      map[c] += num(p.price, 0);
    });
    return order.map(function (c) { return { category: c, total: map[c] }; })
      .sort(function (a, b) { return b.total - a.total; });
  }

  function openAdvances() {
    return DB.advances.filter(function (a) { return !isClosed(a); })
      .sort(function (a, b) { return String(b.openedAt).localeCompare(String(a.openedAt)); });
  }

  function closedAdvances() {
    return DB.advances.filter(isClosed)
      .sort(function (a, b) { return String(b.closedAt).localeCompare(String(a.closedAt)); });
  }

  function nextNo() {
    var max = 0;
    DB.advances.forEach(function (a) {
      var n = parseInt(String(a.no).replace(/[^\d]/g, ''), 10);
      if (isFinite(n) && n > max) max = n;
    });
    return String(max + 1);
  }

  function noTaken(no, exceptId) {
    var target = str(no).toLowerCase();
    return DB.advances.some(function (a) {
      return a.id !== exceptId && str(a.no).toLowerCase() === target;
    });
  }

  /* ---------- mutations ---------- */

  function createAdvance(data) {
    var no = str(data.no);
    var amount = num(data.amount, 0);
    if (!no) return { ok: false, error: 'رقم العهدة مطلوب' };
    if (noTaken(no)) return { ok: false, error: 'رقم العهدة ' + no + ' مستخدم بالفعل' };
    if (!(amount > 0)) return { ok: false, error: 'مبلغ العهدة يجب أن يكون أكبر من صفر' };

    var advance = {
      id: uid('adv'),
      no: no,
      amount: amount,
      recipient: str(data.recipient),
      project: str(data.project),
      holder: str(data.holder),
      approver: str(data.approver),
      openedAt: nowISO(),
      closedAt: null,
      closedBy: null,
      topups: [],
      purchases: []
    };
    DB.advances.push(advance);
    var res = save();
    if (!res.ok) { DB.advances.pop(); return res; }
    touch('advance', advance.id, 'upsert');
    return { ok: true, advance: advance };
  }

  function closeAdvance(id, who) {
    var a = advanceById(id);
    if (!a) return { ok: false, error: 'العهدة غير موجودة' };
    if (isClosed(a)) return { ok: false, error: 'العهدة مقفولة بالفعل' };
    a.closedAt = nowISO();
    a.closedBy = str(who) || 'بدون حساب';
    var res = save();
    if (!res.ok) { a.closedAt = null; a.closedBy = null; return res; }
    touch('advance', a.id, 'upsert');
    logEvent('قفل', 'advance', 'عهدة رقم ' + a.no);
    return { ok: true, advance: a };
  }

  /* Undo a close. Explicit, and it puts the advance back exactly where it was
     so it can be corrected instead of the user starting a new one. */
  function reopenAdvance(id) {
    var a = advanceById(id);
    if (!a) return { ok: false, error: 'العهدة غير موجودة' };
    if (!isClosed(a)) return { ok: false, error: 'العهدة مفتوحة بالفعل' };
    var wasAt = a.closedAt;
    var wasBy = a.closedBy;
    a.closedAt = null;
    a.closedBy = null;
    var res = save();
    if (!res.ok) { a.closedAt = wasAt; a.closedBy = wasBy; return res; }
    touch('advance', a.id, 'upsert');
    logEvent('إعادة فتح', 'advance', 'عهدة رقم ' + a.no);
    return { ok: true, advance: a };
  }

  /* Money added to an existing advance, so a top-up does not need a new
     advance number and a second paper trail. */
  function addTopup(advanceId, data) {
    var a = advanceById(advanceId);
    if (!a) return { ok: false, error: 'العهدة غير موجودة' };
    if (isClosed(a)) return { ok: false, error: 'العهدة مقفولة، لا يمكن إضافة مبلغ' };
    var amount = num(data && data.amount, NaN);
    if (!isFinite(amount) || amount <= 0) return { ok: false, error: 'اكتب مبلغاً صحيحاً' };
    var t = { id: uid('top'), amount: amount, note: str(data && data.note), at: nowISO() };
    a.topups = (a.topups || []).concat([t]);
    var res = save();
    if (!res.ok) { a.topups = a.topups.filter(function (x) { return x.id !== t.id; }); return res; }
    touch('topup', t.id, 'upsert');
    logEvent('إضافة مبلغ', 'topup', fmtNum(amount) + ' على عهدة رقم ' + a.no);
    return { ok: true, topup: t, advance: a };
  }

  function deleteTopup(advanceId, topupId) {
    var a = advanceById(advanceId);
    if (!a) return { ok: false, error: 'العهدة غير موجودة' };
    if (isClosed(a)) return { ok: false, error: 'العهدة مقفولة' };
    var gone = null;
    (a.topups || []).forEach(function (t) { if (t.id === topupId) gone = t; });
    if (!gone) return { ok: false, error: 'غير موجود' };
    a.topups = a.topups.filter(function (t) { return t.id !== topupId; });
    var res = save();
    if (!res.ok) return res;
    tomb('topup', topupId, gone.serverId || null);
    touch('topup', topupId, 'delete');
    return { ok: true };
  }

  /* Who may do what. With one account these are names on the paper trail; the
     moment a second person signs in with the approver's address, the approvals
     screen is theirs to act on. */
  function pendingApprovals() {
    var out = [];
    DB.advances.forEach(function (a) {
      if (isClosed(a)) return;
      (a.purchases || []).forEach(function (p) {
        if (!p.approvalState) out.push({ advance: a, purchase: p });
      });
    });
    return out;
  }

  function setApproval(advanceId, purchaseId, state, who, note) {
    var a = advanceById(advanceId);
    if (!a) return { ok: false, error: 'العهدة غير موجودة' };
    if (isClosed(a)) return { ok: false, error: 'العهدة مقفولة' };
    var p = null;
    a.purchases.forEach(function (x) { if (x.id === purchaseId) p = x; });
    if (!p) return { ok: false, error: 'الصنف غير موجود' };
    var before = { s: p.approvalState, by: p.approvedBy, at: p.approvedAt, note: p.approvalNote };
    p.approvalState = state;
    p.approvedBy = str(who) || 'بدون حساب';
    p.approvedAt = nowISO();
    p.approvalNote = str(note);
    var res = save();
    if (!res.ok) {
      p.approvalState = before.s; p.approvedBy = before.by; p.approvedAt = before.at; p.approvalNote = before.note;
      return res;
    }
    touch('purchase', p.id, 'upsert');
    logEvent(state === 'approved' ? 'اعتماد' : 'رفض', 'purchase', p.name);
    return { ok: true, purchase: p };
  }

  /* A receipt photo, already shrunk by the caller. Adding one later is allowed
     while the advance is open; a closed advance is read-only. */
  function setPurchasePhoto(advanceId, purchaseId, dataUrl) {
    var a = advanceById(advanceId);
    if (!a) return { ok: false, error: 'العهدة غير موجودة' };
    if (isClosed(a)) return { ok: false, error: 'العهدة مقفولة' };
    var p = null;
    a.purchases.forEach(function (x) { if (x.id === purchaseId) p = x; });
    if (!p) return { ok: false, error: 'الصنف غير موجود' };
    p.photo = dataUrl || null;
    var res = save();
    if (!res.ok) return res;
    touch('purchase', p.id, 'upsert');
    logEvent(dataUrl ? 'صورة' : 'حذف صورة', 'purchase', p.name);
    return { ok: true };
  }

  function deleteAdvance(id) {
    var a = advanceById(id);
    if (!a) return { ok: false, error: 'العهدة غير موجودة' };
    if (isClosed(a)) return { ok: false, error: 'لا يمكن حذف عهدة مقفولة' };
    if ((a.purchases || []).length > 0) return { ok: false, error: 'احذف المشتريات أولاً أو اقفل العهدة' };
    var serverId = a.serverId || null;
    var kids = (a.purchases || []).map(function (p) { return { id: p.id, serverId: p.serverId || null }; });
    DB.advances = DB.advances.filter(function (x) { return x.id !== id; });
    var res = save();
    if (!res.ok) return res;
    /* Soft delete: the row is marked on the server, never removed, so the
       other device learns about it instead of resurrecting it. */
    kids.forEach(function (p) { tomb('purchase', p.id, p.serverId); });
    (a.topups || []).forEach(function (t) { tomb('topup', t.id, t.serverId || null); });
    tomb('advance', id, serverId);
    touch('advance', id, 'delete');
    return { ok: true };
  }

  function addPurchase(advanceId, data) {
    var a = advanceById(advanceId);
    if (!a) return { ok: false, error: 'العهدة غير موجودة' };
    if (isClosed(a)) return { ok: false, error: 'العهدة مقفولة، لا يمكن إضافة مشتريات' };
    var name = str(data.name);
    var price = num(data.price, NaN);
    if (!name) return { ok: false, error: 'اسم الصنف مطلوب' };
    if (!isFinite(price) || price <= 0) return { ok: false, error: 'اكتب سعراً صحيحاً' };

    var p = {
      id: uid('pur'),
      name: name,
      price: price,
      category: str(data.category) || 'أخرى',
      createdAt: nowISO(),
      photo: null,
      approvalState: null,
      approvedBy: null,
      approvedAt: null,
      approvalNote: null
    };
    a.purchases.push(p);
    var res = save();
    if (!res.ok) { a.purchases.pop(); return res; }
    touch('purchase', p.id, 'upsert');
    return { ok: true, purchase: p, advance: a };
  }

  function updatePurchase(advanceId, purchaseId, data) {
    var a = advanceById(advanceId);
    if (!a) return { ok: false, error: 'العهدة غير موجودة' };
    if (isClosed(a)) return { ok: false, error: 'العهدة مقفولة' };
    var p = null;
    for (var i = 0; i < a.purchases.length; i++) if (a.purchases[i].id === purchaseId) p = a.purchases[i];
    if (!p) return { ok: false, error: 'الصنف غير موجود' };

    var name = str(data.name);
    var price = num(data.price, NaN);
    if (!name) return { ok: false, error: 'اسم الصنف مطلوب' };
    if (!isFinite(price) || price <= 0) return { ok: false, error: 'اكتب سعراً صحيحاً' };

    var before = { name: p.name, price: p.price, category: p.category };
    p.name = name;
    p.price = price;
    p.category = str(data.category) || p.category || 'أخرى';
    var res = save();
    if (!res.ok) { p.name = before.name; p.price = before.price; p.category = before.category; return res; }
    touch('purchase', p.id, 'upsert');
    return { ok: true, purchase: p };
  }

  function deletePurchase(advanceId, purchaseId) {
    var a = advanceById(advanceId);
    if (!a) return { ok: false, error: 'العهدة غير موجودة' };
    if (isClosed(a)) return { ok: false, error: 'العهدة مقفولة' };
    var before = a.purchases.length;
    var gone = null;
    a.purchases.forEach(function (p) { if (p.id === purchaseId) gone = p; });
    a.purchases = a.purchases.filter(function (p) { return p.id !== purchaseId; });
    if (a.purchases.length === before) return { ok: false, error: 'الصنف غير موجود' };
    var res = save();
    if (!res.ok) return res;
    tomb('purchase', purchaseId, gone ? (gone.serverId || null) : null);
    touch('purchase', purchaseId, 'delete');
    return { ok: true };
  }

  /* ---------- settings ---------- */

  function categories() {
    var list = DEFAULT_CATEGORIES.slice();
    (DB.settings.customCategories || []).forEach(function (c) {
      if (list.indexOf(c) === -1) list.push(c);
    });
    return list;
  }

  function addCategory(name) {
    var c = str(name);
    if (!c) return { ok: false, error: 'اكتب اسم التصنيف' };
    if (categories().indexOf(c) === -1) {
      DB.settings.customCategories = (DB.settings.customCategories || []).concat([c]);
      var res = save();
      if (!res.ok) return res;
    }
    return { ok: true, category: c };
  }

  function saveSettings(patch) {
    DB.settings = Object.assign({}, DB.settings, patch || {});
    var res = save();
    return res.ok ? { ok: true, settings: DB.settings } : res;
  }

  /* ---------- search ---------- */

  function norm(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670]/g, '')
      .replace(/[أإآ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function fmtDate(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '/' + p(d.getMonth() + 1) + '/' + p(d.getDate());
  }

  function fmtTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function searchAdvances(list, q) {
    var nq = norm(q);
    if (!nq) return list;
    return list.filter(function (a) {
      var hay = [
        a.no, a.recipient, a.project,
        fmtDate(a.openedAt), fmtDate(a.closedAt),
        fmtTime(a.openedAt), fmtTime(a.closedAt),
        String(a.amount)
      ].join(' ');
      return norm(hay).indexOf(nq) >= 0;
    });
  }

  /* ---------- import from the old app's Excel export ---------- */

  /**
   * Insert an advance exactly as it was in the old app: its own number,
   * amount and dates, and its purchases with their original timestamps.
   * Caller is responsible for skipping duplicates (see import.js planImport).
   */
  function importAdvance(data) {
    var advance = {
      id: uid('adv'),
      no: str(data.no),
      amount: num(data.amount, 0),
      recipient: str(data.recipient),
      project: str(data.project),
      openedAt: data.openedAt || nowISO(),
      closedAt: data.closedAt || null,
      closedBy: data.closedBy || null,
      topups: [],
      purchases: (data.purchases || []).map(function (p) {
        return {
          id: uid('pur'),
          name: str(p.name),
          price: num(p.price, 0),
          category: str(p.category) || 'أخرى',
          createdAt: p.createdAt || data.openedAt || nowISO()
        };
      })
    };
    DB.advances.push(advance);
    return advance;
  }

  function importMany(advances) {
    var added = 0;
    (advances || []).forEach(function (a) {
      if (!a) return;
      importAdvance(a);
      added += 1;
    });
    var res = save();
    if (!res.ok) return res;
    queueAll();
    return { ok: true, added: added };
  }

  /* ---------- backup ---------- */

  function backupObject() {
    return {
      app: 'ohda',
      version: 1,
      exportedAt: nowISO(),
      settings: DB.settings,
      advances: DB.advances
    };
  }

  function restoreObject(payload, mode) {
    if (!payload || typeof payload !== 'object') return { ok: false, error: 'ملف غير صالح' };
    var advs = Array.isArray(payload.advances) ? payload.advances : null;
    if (!advs) return { ok: false, error: 'الملف لا يحتوي على عهد' };

    if (mode === 'merge') {
      advs.forEach(function (a) {
        var exists = DB.advances.some(function (x) {
          return (a.id && x.id === a.id) || (a.no && str(x.no) === str(a.no));
        });
        if (!exists) DB.advances.push(a);
      });
    } else {
      DB.advances = advs;
      if (payload.settings) DB.settings = Object.assign({}, DEFAULT_SETTINGS, payload.settings);
    }
    load();
    var res = save();
    if (!res.ok) return res;
    queueAll();
    return { ok: true, count: DB.advances.length };
  }

  function resetAll() {
    DB.advances = [];
    return save();
  }

  function totals() {
    var open = openAdvances();
    var closed = closedAdvances();
    return {
      openCount: open.length,
      closedCount: closed.length,
      openRemaining: open.reduce(function (s, a) { return s + remaining(a); }, 0),
      openSpent: open.reduce(function (s, a) { return s + spent(a); }, 0),
      openAmount: open.reduce(function (s, a) { return s + advanceTotal(a); }, 0),
      purchases: DB.advances.reduce(function (s, a) { return s + (a.purchases || []).length; }, 0)
    };
  }

  global.Store = {
    DB: DB,
    load: load,
    save: save,
    onChange: onChange,
    uid: uid,
    num: num,
    str: str,
    norm: norm,
    nowISO: nowISO,
    fmtDate: fmtDate,
    fmtTime: fmtTime,
    advanceById: advanceById,
    isClosed: isClosed,
    spent: spent,
    advanceTotal: advanceTotal,
    topupTotal: topupTotal,
    addTopup: addTopup,
    deleteTopup: deleteTopup,
    reopenAdvance: reopenAdvance,
    setPurchasePhoto: setPurchasePhoto,
    setApproval: setApproval,
    pendingApprovals: pendingApprovals,
    remaining: remaining,
    percentUsed: percentUsed,
    categoryTotals: categoryTotals,
    openAdvances: openAdvances,
    closedAdvances: closedAdvances,
    searchAdvances: searchAdvances,
    nextNo: nextNo,
    noTaken: noTaken,
    createAdvance: createAdvance,
    closeAdvance: closeAdvance,
    deleteAdvance: deleteAdvance,
    importAdvance: importAdvance,
    importMany: importMany,
    logEntries: logEntries,
    addPurchase: addPurchase,
    updatePurchase: updatePurchase,
    deletePurchase: deletePurchase,
    categories: categories,
    addCategory: addCategory,
    saveSettings: saveSettings,
    backupObject: backupObject,
    restoreObject: restoreObject,
    resetAll: resetAll,
    totals: totals
  };
})(window);
