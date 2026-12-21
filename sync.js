/* ==========================================================================
   sync.js — optional cloud sync for عهدة
   --------------------------------------------------------------------------
   The app works completely offline. This layer sits behind it: the device
   keeps the whole register in localStorage, and this file moves changes to
   and from Postgres when there is a network and a signed-in account.

   Rules it follows, all chosen so that a phone with no signal can never lose
   or silently overwrite the user's money records:

   1. Local first. Every write lands on the device before anything is sent.
      A change is queued in an outbox and pushed when possible.
   2. Pull before push when the device is empty, so a fresh phone fills up
      instead of pushing an empty register over the real one.
   3. updated_at comes from the server clock (a trigger sets it), never from
      the device. Merge decisions use it, so a wrong phone clock cannot win.
   4. Deletes are soft. A row is marked deleted_at and stays in the database,
      so a delete on one device can reach the other instead of being
      resurrected by the next pull.
   5. A row changed on both devices is a conflict: the local edit is kept,
      pushed, and the pair is written to a conflict log the user can read.
      Nothing is discarded without a trace.
   ========================================================================== */
(function (global) {
  'use strict';

  /* The project this app was built against. The publishable key is safe to
     ship in the app: it carries no privileges beyond what row level security
     allows, and every row is fenced to its owner. */
  var URL_BASE = 'https://ihvdiuhopzgzawkjymap.supabase.co';
  var API_KEY = 'sb_publishable_zXtPJupjKYbT80oADy-vEw_EaQ0ijpT';

  var K = {
    session: 'ohda_sync_session_v1',
    outbox: 'ohda_outbox_v1',
    tombs: 'ohda_tombstones_v1',
    conflicts: 'ohda_conflicts_v1',
    meta: 'ohda_sync_meta_v1'
  };

  var SYNC_INTERVAL_MS = 90000;
  var PULL_OVERLAP_MS = 5000;   /* re-read a few seconds on every incremental pull */
  var MAX_CONFLICTS = 50;

  var state = {
    busy: false,
    status: 'off',      /* off | signedout | idle | syncing | error | offline */
    message: '',
    lastError: '',
    timer: null,
    debounce: null
  };

  /* ---------- small helpers ---------- */

  function $(id) { return document.getElementById(id); }

  function read(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var v = JSON.parse(raw);
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }

  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch (e) { return false; }
  }

  function uuid() {
    if (global.crypto && crypto.randomUUID) {
      try { return crypto.randomUUID(); } catch (e) { /* fall through */ }
    }
    var bytes = new Uint8Array(16);
    if (global.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    var hex = [];
    for (var j = 0; j < 16; j++) hex.push((bytes[j] + 0x100).toString(16).slice(1));
    return hex.slice(0, 4).join('') + '-' + hex.slice(4, 6).join('') + '-' +
      hex.slice(6, 8).join('') + '-' + hex.slice(8, 10).join('') + '-' + hex.slice(10, 16).join('');
  }

  function nowISO() { return new Date().toISOString(); }

  function iso(ms) {
    var d = new Date(ms);
    return isNaN(d.getTime()) ? '' : d.toISOString();
  }

  function fmtWhen(isoStr) {
    if (!isoStr) return '';
    var d = new Date(isoStr);
    if (isNaN(d.getTime())) return '';
    var p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + '  ' + p(d.getDate()) + '/' + p(d.getMonth() + 1);
  }

  /* ---------- session ---------- */

  function session() {
    var s = read(K.session, null);
    if (!s || !s.access_token) return null;
    return s;
  }

  function saveSession(payload) {
    if (!payload || !payload.access_token) return null;
    var s = {
      access_token: payload.access_token,
      refresh_token: payload.refresh_token || '',
      expires_at: payload.expires_at ? payload.expires_at * 1000 : Date.now() + 3000000,
      email: (payload.user && payload.user.email) || (session() || {}).email || '',
      user_id: (payload.user && payload.user.id) || (session() || {}).user_id || ''
    };
    write(K.session, s);
    return s;
  }

  function clearSession() { write(K.session, null); }

  /* ---------- http ---------- */

  function headers(token, extra) {
    var h = {
      'apikey': API_KEY,
      'Content-Type': 'application/json'
    };
    if (token) h['Authorization'] = 'Bearer ' + token;
    if (extra) for (var k in extra) if (extra.hasOwnProperty(k)) h[k] = extra[k];
    return h;
  }

  function authCall(path, body) {
    return fetch(URL_BASE + path, {
      method: 'POST',
      headers: headers(null),
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.text().then(function (t) {
        var data = null;
        try { data = t ? JSON.parse(t) : null; } catch (e) { data = null; }
        if (!r.ok) {
          var msg = (data && (data.msg || data.error_description || data.error || data.message)) || ('HTTP ' + r.status);
          var err = new Error(msg);
          err.status = r.status;
          throw err;
        }
        return data;
      });
    });
  }

  function refreshSession() {
    var s = session();
    if (!s || !s.refresh_token) return Promise.reject(new Error('no session'));
    return authCall('/auth/v1/token?grant_type=refresh_token', { refresh_token: s.refresh_token })
      .then(function (payload) { return saveSession(payload); });
  }

  function ensureToken() {
    var s = session();
    if (!s) return Promise.reject(new Error('not signed in'));
    if (s.expires_at && s.expires_at - Date.now() > 60000) return Promise.resolve(s.access_token);
    return refreshSession().then(function (fresh) { return fresh.access_token; });
  }

  /* One REST call as the signed-in user. A 401 refreshes the token once and
     retries, which is what makes a phone that has been asleep for a day work
     again without asking for the password. */
  function rest(path, options, retried) {
    options = options || {};
    return ensureToken().then(function (token) {
      return fetch(URL_BASE + path, {
        method: options.method || 'GET',
        headers: headers(token, options.headers),
        body: options.body
      });
    }).then(function (r) {
      if (r.status === 401 && !retried) {
        return refreshSession().then(function () { return rest(path, options, true); });
      }
      return r.text().then(function (t) {
        var data = null;
        try { data = t ? JSON.parse(t) : null; } catch (e) { data = null; }
        if (!r.ok) {
          var msg = (data && (data.message || data.hint || data.error)) || ('HTTP ' + r.status);
          var err = new Error(msg);
          err.status = r.status;
          throw err;
        }
        return data;
      });
    });
  }

  /* ---------- outbox ---------- */

  function outbox() { return read(K.outbox, []); }
  function setOutbox(list) { write(K.outbox, list); }

  function enqueue(kind, id, op) {
    if (!id) return;
    var list = outbox().filter(function (e) { return !(e.kind === kind && e.id === id); });
    list.push({ kind: kind, id: id, op: op || 'upsert', ts: nowISO() });
    setOutbox(list);
    updatePill();
    schedule(1500);
  }

  function dequeue(kind, id) {
    setOutbox(outbox().filter(function (e) { return !(e.kind === kind && e.id === id); }));
  }

  function isQueued(kind, id) {
    return outbox().some(function (e) { return e.kind === kind && e.id === id; });
  }

  function pendingCount() { return outbox().length; }

  /* ---------- tombstones (soft deletes waiting to be sent) ---------- */

  function tombstones() { return read(K.tombs, []); }
  function setTombstones(list) { write(K.tombs, list); }

  function addTombstone(kind, id, serverId) {
    var list = tombstones().filter(function (t) { return !(t.kind === kind && t.id === id); });
    list.push({ kind: kind, id: id, serverId: serverId || null, at: nowISO() });
    setTombstones(list);
  }

  function dropTombstone(kind, id) {
    setTombstones(tombstones().filter(function (t) { return !(t.kind === kind && t.id === id); }));
  }

  /* ---------- conflict log ---------- */

  function conflicts() { return read(K.conflicts, []); }

  function logConflict(kind, id, local, server, fields) {
    var list = conflicts();
    list.unshift({
      at: nowISO(),
      kind: kind,
      id: id,
      label: kind === 'advance' ? ('عهدة ' + (local.no || '')) : (local.name || ''),
      fields: fields,
      local: local,
      server: server
    });
    write(K.conflicts, list.slice(0, MAX_CONFLICTS));
  }

  /* ---------- row mapping ---------- */

  function advanceRow(a) {
    return {
      id: a.serverId,
      no: String(a.no || ''),
      amount: Number(a.amount || 0),
      recipient: a.recipient || '',
      project: a.project || '',
      opened_at: a.openedAt || nowISO(),
      closed_at: a.closedAt || null,
      deleted_at: null,
      client_id: a.id
    };
  }

  function purchaseRow(p, advanceServerId) {
    return {
      id: p.serverId,
      advance_id: advanceServerId,
      name: p.name || '',
      price: Number(p.price || 0),
      category: p.category || 'أخرى',
      created_at: p.createdAt || nowISO(),
      deleted_at: null,
      client_id: p.id
    };
  }

  function allPurchases() {
    var out = [];
    (Store.DB.advances || []).forEach(function (a) {
      (a.purchases || []).forEach(function (p) { out.push({ advance: a, purchase: p }); });
    });
    return out;
  }

  function findPurchase(id) {
    var hit = null;
    allPurchases().forEach(function (x) { if (x.purchase.id === id) hit = x; });
    return hit;
  }

  function findAdvanceByServerId(serverId) {
    var hit = null;
    (Store.DB.advances || []).forEach(function (a) { if (a.serverId === serverId) hit = a; });
    return hit;
  }

  function findAdvanceByClientId(clientId) {
    var hit = null;
    (Store.DB.advances || []).forEach(function (a) { if (a.id === clientId) hit = a; });
    return hit;
  }

  /* ---------- push ---------- */

  function pushAdvance(a) {
    if (!a.serverId) a.serverId = uuid();
    return rest('/rest/v1/advances?on_conflict=id', {
      method: 'POST',
      headers: { 'Prefer': 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify([advanceRow(a)])
    }).then(function (rows) {
      var row = rows && rows[0];
      if (row && row.updated_at) a.updatedAt = row.updated_at;
      dequeue('advance', a.id);
      return row;
    });
  }

  function pushPurchase(entry) {
    var a = entry.advance;
    var p = entry.purchase;
    var ensure = a.serverId ? Promise.resolve(a) : pushAdvance(a);
    return ensure.then(function (parent) {
      if (!p.serverId) p.serverId = uuid();
      return rest('/rest/v1/purchases?on_conflict=id', {
        method: 'POST',
        headers: { 'Prefer': 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify([purchaseRow(p, parent.serverId)])
      });
    }).then(function (rows) {
      var row = rows && rows[0];
      if (row && row.updated_at) p.updatedAt = row.updated_at;
      dequeue('purchase', p.id);
      return row;
    });
  }

  function pushDelete(t) {
    var table = t.kind === 'advance' ? 'advances' : 'purchases';
    if (!t.serverId) { dropTombstone(t.kind, t.id); return Promise.resolve(); }
    return rest('/rest/v1/' + table + '?id=eq.' + t.serverId, {
      method: 'PATCH',
      headers: { 'Prefer': 'return=minimal' },
      body: JSON.stringify({ deleted_at: t.at || nowISO() })
    }).then(function () { dropTombstone(t.kind, t.id); });
  }

  function pushAll() {
    var entries = outbox();
    if (!entries.length && !tombstones().length) return Promise.resolve();

    /* advances first: a purchase cannot be sent before its parent exists */
    var advanceIds = [];
    entries.forEach(function (e) {
      if (e.kind === 'advance' && e.op !== 'delete' && advanceIds.indexOf(e.id) === -1) advanceIds.push(e.id);
    });

    var chain = Promise.resolve();
    advanceIds.forEach(function (id) {
      chain = chain.then(function () {
        var a = Store.advanceById(id);
        if (!a) { dequeue('advance', id); return null; }
        return pushAdvance(a).catch(function (err) { throw err; });
      });
    });

    var purchaseIds = [];
    entries.forEach(function (e) {
      if (e.kind === 'purchase' && e.op !== 'delete' && purchaseIds.indexOf(e.id) === -1) purchaseIds.push(e.id);
    });
    purchaseIds.forEach(function (id) {
      chain = chain.then(function () {
        var entry = findPurchase(id);
        if (!entry) { dequeue('purchase', id); return null; }
        return pushPurchase(entry);
      });
    });

    tombstones().forEach(function (t) {
      chain = chain.then(function () { return pushDelete(t); });
    });

    return chain.then(function () {
      if (Store.save) Store.save();
    });
  }

  /* ---------- pull ---------- */

  function mergeAdvanceRow(row) {
    var local = findAdvanceByClientId(row.client_id) || findAdvanceByServerId(row.id);
    var changed = false;

    if (!local) {
      if (row.deleted_at) return false;
      local = {
        id: row.client_id || ('adv_' + String(row.id).slice(0, 8)),
        serverId: row.id,
        no: row.no || '',
        amount: Number(row.amount || 0),
        recipient: row.recipient || '',
        project: row.project || '',
        openedAt: row.opened_at,
        closedAt: row.closed_at || null,
        updatedAt: row.updated_at,
        purchases: []
      };
      Store.DB.advances.push(local);
      return true;
    }

    var dirty = isQueued('advance', local.id);
    var serverNewer = !local.updatedAt || String(row.updated_at) > String(local.updatedAt);

    if (row.deleted_at) {
      if (dirty) {
        logConflict('advance', local.id, { no: local.no, amount: local.amount, deleted_at: null },
          { no: row.no, amount: row.amount, deleted_at: row.deleted_at }, ['deleted_at']);
        return false;
      }
      Store.DB.advances = Store.DB.advances.filter(function (x) { return x.id !== local.id; });
      return true;
    }

    if (dirty && serverNewer) {
      var fields = [];
      if (String(local.no) !== String(row.no)) fields.push('no');
      if (Number(local.amount) !== Number(row.amount)) fields.push('amount');
      if (String(local.recipient || '') !== String(row.recipient || '')) fields.push('recipient');
      if (String(local.project || '') !== String(row.project || '')) fields.push('project');
      if ((local.closedAt || null) !== (row.closed_at || null)) fields.push('closed_at');
      if (fields.length) {
        logConflict('advance', local.id,
          { no: local.no, amount: local.amount, recipient: local.recipient, project: local.project, closed_at: local.closedAt },
          { no: row.no, amount: row.amount, recipient: row.recipient, project: row.project, closed_at: row.closed_at },
          fields);
      }
      return false;   /* local stays, and the outbox will push it */
    }

    if (!dirty && serverNewer) {
      local.serverId = row.id;
      local.no = row.no || '';
      local.amount = Number(row.amount || 0);
      local.recipient = row.recipient || '';
      local.project = row.project || '';
      local.openedAt = row.opened_at;
      local.closedAt = row.closed_at || null;
      local.updatedAt = row.updated_at;
      return true;
    }

    if (!local.serverId) { local.serverId = row.id; changed = true; }
    return changed;
  }

  function mergePurchaseRow(row) {
    var parent = findAdvanceByServerId(row.advance_id);
    if (!parent) return false;

    var local = null;
    (parent.purchases || []).forEach(function (p) {
      if ((row.client_id && p.id === row.client_id) || p.serverId === row.id) local = p;
    });

    if (!local) {
      if (row.deleted_at) return false;
      parent.purchases.push({
        id: row.client_id || ('pur_' + String(row.id).slice(0, 8)),
        serverId: row.id,
        name: row.name || '',
        price: Number(row.price || 0),
        category: row.category || 'أخرى',
        createdAt: row.created_at,
        updatedAt: row.updated_at
      });
      return true;
    }

    var dirty = isQueued('purchase', local.id);
    var serverNewer = !local.updatedAt || String(row.updated_at) > String(local.updatedAt);

    if (row.deleted_at) {
      if (dirty) {
        logConflict('purchase', local.id, { name: local.name, price: local.price, deleted_at: null },
          { name: row.name, price: row.price, deleted_at: row.deleted_at }, ['deleted_at']);
        return false;
      }
      parent.purchases = parent.purchases.filter(function (p) { return p.id !== local.id; });
      return true;
    }

    if (dirty && serverNewer) {
      var fields = [];
      if (String(local.name) !== String(row.name)) fields.push('name');
      if (Number(local.price) !== Number(row.price)) fields.push('price');
      if (String(local.category) !== String(row.category)) fields.push('category');
      if (fields.length) {
        logConflict('purchase', local.id,
          { name: local.name, price: local.price, category: local.category },
          { name: row.name, price: row.price, category: row.category }, fields);
      }
      return false;
    }

    if (!dirty && serverNewer) {
      local.serverId = row.id;
      local.name = row.name || '';
      local.price = Number(row.price || 0);
      local.category = row.category || 'أخرى';
      local.createdAt = row.created_at;
      local.updatedAt = row.updated_at;
      return true;
    }

    if (!local.serverId) { local.serverId = row.id; return true; }
    return false;
  }

  function pull() {
    var meta = read(K.meta, {});
    var since = meta.lastPullAt ? new Date(new Date(meta.lastPullAt).getTime() - PULL_OVERLAP_MS).toISOString() : null;
    var q = since ? ('&updated_at=gt.' + encodeURIComponent(since)) : '';

    return Promise.all([
      rest('/rest/v1/advances?select=*&order=updated_at.asc' + q),
      rest('/rest/v1/purchases?select=*&order=updated_at.asc' + q)
    ]).then(function (res) {
      var advRows = res[0] || [];
      var purRows = res[1] || [];
      var changed = false;
      var newest = meta.lastPullAt || null;

      advRows.forEach(function (row) {
        if (mergeAdvanceRow(row)) changed = true;
        if (!newest || String(row.updated_at) > String(newest)) newest = row.updated_at;
      });
      purRows.forEach(function (row) {
        if (mergePurchaseRow(row)) changed = true;
        if (!newest || String(row.updated_at) > String(newest)) newest = row.updated_at;
      });

      meta.lastPullAt = newest;
      write(K.meta, meta);

      if (changed) {
        Store.save();
        try { document.dispatchEvent(new Event('ohda-synced')); } catch (e) { /* older webview */ }
      }
    });
  }

  /* ---------- the whole cycle ---------- */

  function syncNow(reason) {
    if (state.busy) return Promise.resolve();
    if (!session()) { setStatus('signedout'); return Promise.resolve(); }
    if (!navigator.onLine) { setStatus('offline'); return Promise.resolve(); }

    state.busy = true;
    setStatus('syncing');

    /* Pull first when this device has nothing of its own to send, so a new
       phone fills with the register instead of overwriting it with an empty one. */
    var start = (pendingCount() === 0 && (Store.DB.advances || []).length === 0)
      ? pull().then(pushAll)
      : pushAll().then(pull);

    return start.then(function () {
      state.lastError = '';
      var meta = read(K.meta, {});
      meta.lastSyncAt = nowISO();
      write(K.meta, meta);
      setStatus('idle');
    }).catch(function (err) {
      state.lastError = err && err.message ? err.message : String(err);
      setStatus('error');
    }).then(function () {
      state.busy = false;
    });
  }

  function schedule(ms) {
    if (state.debounce) clearTimeout(state.debounce);
    state.debounce = setTimeout(function () {
      state.debounce = null;
      syncNow('change');
    }, ms || 2000);
  }

  /* ---------- status pill ---------- */

  function setStatus(s) {
    state.status = s;
    var el = $('syncPill');
    if (!el) return;

    if (!session()) { el.hidden = true; return; }

    var text = '';
    var tone = '';
    if (s === 'syncing') { text = 'جارٍ المزامنة…'; tone = 'busy'; }
    else if (s === 'offline') { text = 'غير متصل'; tone = 'warn'; }
    else if (s === 'error') { text = 'تعذرت المزامنة'; tone = 'err'; }
    else {
      var meta = read(K.meta, {});
      text = pendingCount() > 0 ? ('بانتظار الإرسال ' + pendingCount()) : 'متزامن';
      tone = pendingCount() > 0 ? 'warn' : 'ok';
      if (s === 'idle' && meta.lastSyncAt) el.title = 'آخر مزامنة ' + fmtWhen(meta.lastSyncAt);
    }
    el.hidden = false;
    el.textContent = text;
    el.setAttribute('data-tone', tone);
  }

  function updatePill() { setStatus(state.status === 'off' ? 'idle' : state.status); }

  /* ---------- account actions ---------- */

  function signIn(email, password) {
    return authCall('/auth/v1/token?grant_type=password', { email: email, password: password })
      .then(function (payload) {
        saveSession(payload);
        write(K.meta, {});
        return syncNow('signin').then(function () { return true; });
      });
  }

  function signUp(email, password) {
    return authCall('/auth/v1/signup', { email: email, password: password })
      .then(function (payload) {
        if (payload && payload.access_token) {
          saveSession(payload);
          return syncNow('signup').then(function () { return true; });
        }
        /* Email confirmation is off in this project, so this should not
           happen; if it ever is on, say so instead of pretending. */
        throw new Error('تم إنشاء الحساب. افتح البريد لتأكيده ثم سجّل الدخول.');
      });
  }

  function signOut() {
    clearSession();
    write(K.meta, {});
    setStatus('off');
  }

  /* ---------- screens ---------- */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function openSheet(html) {
    $('sheet').innerHTML = html;
    $('overlay').hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closeSheet() {
    $('overlay').hidden = true;
    $('sheet').innerHTML = '';
    document.body.style.overflow = '';
  }

  function head(title) {
    return '<div class="sheet-head"><h2>' + esc(title) + '</h2>' +
      '<button type="button" class="icon-btn" data-act="close-sheet" aria-label="إغلاق">✕</button></div>';
  }

  function openSyncSheet() {
    var s = session();
    var meta = read(K.meta, {});
    var pend = pendingCount();
    var conf = conflicts().length;

    if (!s) {
      openSheet(
        head('المزامنة بين الأجهزة') +
        '<div class="sheet-card">' +
          '<p class="hint">التطبيق يعمل بدون حساب. الحساب يجعل نفس العهد تظهر على أكثر من جهاز.</p>' +
          '<div class="field"><label for="syncEmail">البريد الإلكتروني</label>' +
            '<input type="email" id="syncEmail" autocomplete="email" dir="ltr" /></div>' +
          '<div class="field"><label for="syncPass">كلمة السر</label>' +
            '<input type="password" id="syncPass" autocomplete="current-password" dir="ltr" /></div>' +
          '<button type="button" class="btn btn-primary btn-block" id="syncDoSignIn">تسجيل الدخول</button>' +
          '<button type="button" class="btn btn-outline btn-block" id="syncDoSignUp" style="margin-top:8px">إنشاء حساب جديد</button>' +
          '<p class="hint" id="syncAuthMsg" style="text-align:center"></p>' +
        '</div>'
      );
      setTimeout(function () {
        var msg = $('syncAuthMsg');
        function busy(on) {
          var a = $('syncDoSignIn'), b = $('syncDoSignUp');
          if (a) a.disabled = on;
          if (b) b.disabled = on;
          if (msg && on) msg.textContent = 'جارٍ…';
        }
        function done(err) {
          busy(false);
          if (err) { if (msg) msg.textContent = err.message || 'تعذر'; return; }
          closeSheet();
          setStatus('idle');
          try { document.dispatchEvent(new Event('ohda-synced')); } catch (e) { /* ignore */ }
        }
        var si = $('syncDoSignIn'), su = $('syncDoSignUp');
        if (si) si.onclick = function () {
          var email = ($('syncEmail').value || '').trim();
          var pass = $('syncPass').value || '';
          if (!email || !pass) { if (msg) msg.textContent = 'اكتب البريد وكلمة السر'; return; }
          busy(true);
          signIn(email, pass).then(function () { done(null); }).catch(done);
        };
        if (su) su.onclick = function () {
          var email = ($('syncEmail').value || '').trim();
          var pass = $('syncPass').value || '';
          if (!email || pass.length < 6) { if (msg) msg.textContent = 'اكتب بريداً وكلمة سر من ٦ أحرف على الأقل'; return; }
          busy(true);
          signUp(email, pass).then(function () { done(null); }).catch(done);
        };
      }, 40);
      return;
    }

    openSheet(
      head('المزامنة بين الأجهزة') +
      '<div class="sheet-card">' +
        '<div class="row-line"><span>الحساب</span><b dir="ltr">' + esc(s.email || '') + '</b></div>' +
        '<div class="row-line"><span>الحالة</span><b>' + esc(statusLabel()) + '</b></div>' +
        '<div class="row-line"><span>آخر مزامنة</span><b>' + esc(fmtWhen(meta.lastSyncAt) || 'لم تتم بعد') + '</b></div>' +
        '<div class="row-line"><span>بانتظار الإرسال</span><b>' + pend + '</b></div>' +
        '<button type="button" class="btn btn-primary btn-block" id="syncNowBtn" style="margin-top:8px">مزامنة الآن</button>' +
        (conf ? '<button type="button" class="btn btn-outline btn-block" id="syncConfBtn" style="margin-top:8px">سجل التعارضات (' + conf + ')</button>' : '') +
        '<button type="button" class="btn btn-outline btn-block" id="syncOutBtn" style="margin-top:8px">تسجيل الخروج</button>' +
        '<p class="hint" id="syncMsg" style="text-align:center">' + esc(state.lastError || '') + '</p>' +
      '</div>'
    );

    setTimeout(function () {
      var btn = $('syncNowBtn');
      var msg = $('syncMsg');
      if (btn) btn.onclick = function () {
        btn.disabled = true;
        if (msg) msg.textContent = 'جارٍ…';
        syncNow('manual').then(function () {
          btn.disabled = false;
          openSyncSheet();
        });
      };
      var out = $('syncOutBtn');
      if (out) out.onclick = function () { signOut(); closeSheet(); };
      var cf = $('syncConfBtn');
      if (cf) cf.onclick = openConflictSheet;
    }, 40);
  }

  function statusLabel() {
    if (state.status === 'syncing') return 'جارٍ المزامنة…';
    if (state.status === 'offline') return 'غير متصل';
    if (state.status === 'error') return 'تعذرت المزامنة';
    return pendingCount() ? 'بانتظار الإرسال' : 'متزامن';
  }

  function openConflictSheet() {
    var list = conflicts();
    var body = list.length ? list.map(function (c) {
      return '<div class="sheet-card">' +
        '<div class="row-line"><span>' + (c.kind === 'advance' ? 'عهدة' : 'صنف') + '</span><b>' + esc(c.label) + '</b></div>' +
        '<div class="row-line"><span>الوقت</span><b>' + esc(fmtWhen(c.at)) + '</b></div>' +
        '<div class="row-line"><span>الحقول</span><b>' + esc((c.fields || []).join(', ')) + '</b></div>' +
        '<p class="hint">احتُفظ بتعديل هذا الجهاز وأُرسل. القيمة الأخرى كانت: ' +
        esc(JSON.stringify(c.server)) + '</p>' +
        '</div>';
    }).join('') : '<p class="empty">لا توجد تعارضات.</p>';

    openSheet(head('سجل التعارضات') + body);
  }

  /* ---------- wiring ---------- */

  function init() {
    if (!Store) return;
    Store.onChange(function () {
      if (session()) schedule(2500);
    });

    window.addEventListener('online', function () { if (session()) syncNow('online'); });
    window.addEventListener('offline', function () { if (session()) setStatus('offline'); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && session()) syncNow('visible');
    });

    var pill = $('syncPill');
    if (pill) {
      pill.style.cursor = 'pointer';
      pill.addEventListener('click', openSyncSheet);
    }

    setStatus(session() ? 'idle' : 'off');

    if (session()) syncNow('start');

    if (state.timer) clearInterval(state.timer);
    state.timer = setInterval(function () {
      if (session() && document.visibilityState === 'visible') syncNow('timer');
    }, SYNC_INTERVAL_MS);
  }

  global.Sync = {
    init: init,
    syncNow: syncNow,
    enqueue: enqueue,
    addTombstone: addTombstone,
    openSheet: openSyncSheet,
    signIn: signIn,
    signUp: signUp,
    signOut: signOut,
    status: function () { return state.status; },
    pending: pendingCount,
    conflicts: conflicts,
    session: session,
    _uuid: uuid
  };
})(window);
