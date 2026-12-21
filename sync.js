/* ==========================================================================
   sync.js — optional cloud sync for عهدة
   --------------------------------------------------------------------------
   The app works completely offline. This layer sits behind it: the device
   keeps the whole register in localStorage, and this file moves changes to
   and from Postgres when there is a network and a signed-in account.

   Rules it follows, all chosen so a phone with no signal can never lose or
   silently overwrite the user's money records:

   1. Local first. Every write lands on the device before anything is sent.
      A change is queued in an outbox and pushed when possible.
   2. Pull before push when the device is empty, so a fresh phone fills up
      instead of pushing an empty register over the real one.
   3. A device that already holds a register pushes it up once, on first
      sign-in, so existing work is not stranded on the phone.
   4. updated_at comes from the server clock (a trigger sets it), never from
      the device, so a wrong phone clock cannot win a merge.
   5. Deletes are soft. A row is marked deleted_at and stays in the database,
      so a delete on one device reaches the other instead of being undone by
      the next pull.
   6. A row changed on both devices is a conflict: the local edit is kept and
      pushed, and the pair is written to a conflict log the user can read.
   ========================================================================== */
(function (global) {
  'use strict';

  var URL_BASE = 'https://ihvdiuhopzgzawkjymap.supabase.co';
  var API_KEY = 'sb_publishable_zXtPJupjKYbT80oADy-vEw_EaQ0ijpT';

  var K = {
    session: 'ohda_sync_session_v1',
    outbox: 'ohda_outbox_v1',
    tombs: 'ohda_tombstones_v1',
    conflicts: 'ohda_conflicts_v1',
    deleted: 'ohda_deleted_ids_v1',
    meta: 'ohda_sync_meta_v1'
  };

  var SYNC_INTERVAL_MS = 90000;
  var PULL_OVERLAP_MS = 5000;
  var MAX_CONFLICTS = 50;

  var state = { busy: false, status: 'off', lastError: '', timer: null, debounce: null };

  /* ---------- storage ---------- */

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

  /* ---------- session ---------- */

  function session() {
    var s = read(K.session, null);
    if (!s || !s.access_token) return null;
    return s;
  }

  function saveSession(payload) {
    if (!payload || !payload.access_token) return null;
    var prev = session() || {};
    var s = {
      access_token: payload.access_token,
      refresh_token: payload.refresh_token || '',
      expires_at: payload.expires_at ? payload.expires_at * 1000 : Date.now() + 3000000,
      email: (payload.user && payload.user.email) || prev.email || '',
      user_id: (payload.user && payload.user.id) || prev.user_id || ''
    };
    write(K.session, s);
    return s;
  }

  function clearSession() { write(K.session, null); }

  /* ---------- http ---------- */

  function headers(token, extra) {
    var h = { 'apikey': API_KEY, 'Content-Type': 'application/json' };
    if (token) h['Authorization'] = 'Bearer ' + token;
    if (extra) for (var k in extra) if (extra.hasOwnProperty(k)) h[k] = extra[k];
    return h;
  }

  function parseBody(r) {
    return r.text().then(function (t) {
      var data = null;
      try { data = t ? JSON.parse(t) : null; } catch (e) { data = null; }
      if (!r.ok) {
        var msg = (data && (data.msg || data.error_description || data.error || data.message || data.hint)) || ('HTTP ' + r.status);
        var err = new Error(msg);
        err.status = r.status;
        throw err;
      }
      return data;
    });
  }

  function authCall(path, body) {
    return fetch(URL_BASE + path, {
      method: 'POST',
      headers: headers(null),
      body: JSON.stringify(body || {})
    }).then(parseBody);
  }

  function refreshSession() {
    var s = session();
    if (!s || !s.refresh_token) return Promise.reject(new Error('انتهت الجلسة'));
    return authCall('/auth/v1/token?grant_type=refresh_token', { refresh_token: s.refresh_token })
      .then(function (payload) { return saveSession(payload); });
  }

  function ensureToken() {
    var s = session();
    if (!s) return Promise.reject(new Error('لم تسجل الدخول'));
    if (s.expires_at && s.expires_at - Date.now() > 60000) return Promise.resolve(s.access_token);
    return refreshSession().then(function (fresh) { return fresh.access_token; });
  }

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
      return parseBody(r);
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
    paint();
    if (session()) schedule(1500);
  }

  function dequeue(kind, id) {
    setOutbox(outbox().filter(function (e) { return !(e.kind === kind && e.id === id); }));
  }

  function outboxEntry(kind, id) {
    var hit = null;
    outbox().forEach(function (e) { if (e.kind === kind && e.id === id) hit = e; });
    return hit;
  }

  function isQueued(kind, id) { return !!outboxEntry(kind, id); }

  function pendingCount() { return outbox().length + tombstones().length; }

  /* ---------- tombstones ---------- */

  function tombstones() { return read(K.tombs, []); }
  function setTombstones(list) { write(K.tombs, list); }

  function markDeleted(kind, id) {
    var list = read(K.deleted, []);
    var key = kind + ':' + id;
    if (list.indexOf(key) === -1) {
      list.push(key);
      write(K.deleted, list.slice(-500));
    }
  }

  function wasDeleted(kind, id) {
    return read(K.deleted, []).indexOf(kind + ':' + id) !== -1;
  }

  function addTombstone(kind, id, serverId) {
    markDeleted(kind, id);
    var list = tombstones().filter(function (t) { return !(t.kind === kind && t.id === id); });
    list.push({ kind: kind, id: id, serverId: serverId || null, at: nowISO() });
    setTombstones(list);
  }

  function dropTombstone(kind, id) {
    setTombstones(tombstones().filter(function (t) { return !(t.kind === kind && t.id === id); }));
  }

  /* ---------- conflicts ---------- */

  function conflicts() { return read(K.conflicts, []); }

  function logConflict(kind, id, local, server, fields) {
    var list = conflicts();
    list.unshift({
      at: nowISO(), kind: kind, id: id, fields: fields,
      label: kind === 'advance' ? ('عهدة ' + (local.no || '')) : (local.name || ''),
      local: local, server: server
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
      closed_by: a.closedBy || null,
      holder: a.holder || '',
      approver: a.approver || '',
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
      photo: p.photo || null,
      approved_at: p.approvedAt || null,
      approved_by: p.approvedBy || null,
      approval_note: p.approvalNote || null,
      approval_state: p.approvalState || null,
      deleted_at: null,
      client_id: p.id
    };
  }

  function topupRow(t, advanceServerId) {
    return {
      id: t.serverId,
      advance_id: advanceServerId,
      amount: Number(t.amount || 0),
      note: t.note || '',
      created_at: t.at || nowISO(),
      deleted_at: null,
      client_id: t.id
    };
  }

  function findTopup(id) {
    var hit = null;
    (Store.DB.advances || []).forEach(function (a) {
      (a.topups || []).forEach(function (t) { if (t.id === id) hit = { advance: a, topup: t }; });
    });
    return hit;
  }

  function findPurchase(id) {
    var hit = null;
    (Store.DB.advances || []).forEach(function (a) {
      (a.purchases || []).forEach(function (p) { if (p.id === id) hit = { advance: a, purchase: p }; });
    });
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

  function pushTopup(entry) {
    var a = entry.advance;
    var t = entry.topup;
    var ensure = a.serverId ? Promise.resolve(a) : pushAdvance(a);
    return ensure.then(function (parent) {
      if (!t.serverId) t.serverId = uuid();
      return rest('/rest/v1/topups?on_conflict=id', {
        method: 'POST',
        headers: { 'Prefer': 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify([topupRow(t, parent.serverId)])
      });
    }).then(function (rows) {
      var row = rows && rows[0];
      if (row && row.updated_at) t.updatedAt = row.updated_at;
      dequeue('topup', t.id);
      return row;
    });
  }

  function pushDelete(t) {
    var table = t.kind === 'advance' ? 'advances' : (t.kind === 'topup' ? 'topups' : 'purchases');
    if (!t.serverId) { dropTombstone(t.kind, t.id); return Promise.resolve(); }
    return rest('/rest/v1/' + table + '?id=eq.' + t.serverId, {
      method: 'PATCH',
      headers: { 'Prefer': 'return=minimal' },
      body: JSON.stringify({ deleted_at: t.at || nowISO() })
    }).then(function () { dropTombstone(t.kind, t.id); });
  }

  function pushAll() {
    var entries = outbox();
    var tombs = tombstones();
    if (!entries.length && !tombs.length) return Promise.resolve();

    var advanceIds = [];
    entries.forEach(function (e) {
      if (e.kind === 'advance' && e.op !== 'delete' && advanceIds.indexOf(e.id) === -1) advanceIds.push(e.id);
    });
    var purchaseIds = [];
    entries.forEach(function (e) {
      if (e.kind === 'purchase' && e.op !== 'delete' && purchaseIds.indexOf(e.id) === -1) purchaseIds.push(e.id);
    });

    var chain = Promise.resolve();
    advanceIds.forEach(function (id) {
      chain = chain.then(function () {
        var a = Store.advanceById(id);
        if (!a) { dequeue('advance', id); return null; }
        return pushAdvance(a);
      });
    });
    purchaseIds.forEach(function (id) {
      chain = chain.then(function () {
        var entry = findPurchase(id);
        if (!entry) { dequeue('purchase', id); return null; }
        return pushPurchase(entry);
      });
    });
    var topupIds = [];
    entries.forEach(function (e) {
      if (e.kind === 'topup' && e.op !== 'delete' && topupIds.indexOf(e.id) === -1) topupIds.push(e.id);
    });
    topupIds.forEach(function (id) {
      chain = chain.then(function () {
        var entry = findTopup(id);
        if (!entry) { dequeue('topup', id); return null; }
        return pushTopup(entry);
      });
    });
    tombs.forEach(function (t) {
      chain = chain.then(function () { return pushDelete(t); });
    });
    return chain.then(function () {
      /* a delete is carried by the tombstone list; its outbox marker is done */
      setOutbox(outbox().filter(function (e) { return e.op !== 'delete'; }));
      if (Store.save) Store.save();
    });
  }

  /* ---------- pull ---------- */

  function mergeAdvanceRow(row) {
    var local = findAdvanceByClientId(row.client_id) || findAdvanceByServerId(row.id);

    if (!local) {
      if (row.deleted_at || wasDeleted('advance', row.client_id)) return false;
      Store.DB.advances.push({
        id: row.client_id || ('adv_' + String(row.id).slice(0, 8)),
        serverId: row.id,
        no: row.no || '',
        amount: Number(row.amount || 0),
        recipient: row.recipient || '',
        project: row.project || '',
        openedAt: row.opened_at,
        closedAt: row.closed_at || null,
        closedBy: row.closed_by || null,
        holder: row.holder || '',
        approver: row.approver || '',
        topups: [],
        updatedAt: row.updated_at,
        purchases: []
      });
      return true;
    }

    var dirty = isQueued('advance', local.id);
    var serverNewer = !local.updatedAt || String(row.updated_at) > String(local.updatedAt);

    if (row.deleted_at) {
      var mine = outboxEntry('advance', local.id);
      if (mine && mine.op === 'delete') {
        Store.DB.advances = Store.DB.advances.filter(function (x) { return x.id !== local.id; });
        dequeue('advance', local.id);
        return true;
      }
      if (dirty) {
        logConflict('advance', local.id,
          { no: local.no, amount: local.amount, deleted_at: null },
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
      return false;
    }

    if (!dirty && serverNewer) {
      local.serverId = row.id;
      local.no = row.no || '';
      local.amount = Number(row.amount || 0);
      local.recipient = row.recipient || '';
      local.project = row.project || '';
      local.openedAt = row.opened_at;
      local.closedAt = row.closed_at || null;
      local.closedBy = row.closed_by || null;
      local.holder = row.holder || '';
      local.approver = row.approver || '';
      local.updatedAt = row.updated_at;
      return true;
    }

    if (!local.serverId) { local.serverId = row.id; return true; }
    return false;
  }

  function mergeTopupRow(row) {
    var parent = findAdvanceByServerId(row.advance_id);
    if (!parent) return false;
    parent.topups = parent.topups || [];

    var local = null;
    parent.topups.forEach(function (t) {
      if ((row.client_id && t.id === row.client_id) || t.serverId === row.id) local = t;
    });

    if (!local) {
      if (row.deleted_at || wasDeleted('topup', row.client_id)) return false;
      parent.topups.push({
        id: row.client_id || ('top_' + String(row.id).slice(0, 8)),
        serverId: row.id,
        amount: Number(row.amount || 0),
        note: row.note || '',
        at: row.created_at,
        updatedAt: row.updated_at
      });
      return true;
    }

    var dirty = isQueued('topup', local.id);
    var serverNewer = !local.updatedAt || String(row.updated_at) > String(local.updatedAt);

    if (row.deleted_at) {
      var mineT = outboxEntry('topup', local.id);
      if (mineT && mineT.op === 'delete') {
        parent.topups = parent.topups.filter(function (t) { return t.id !== local.id; });
        dequeue('topup', local.id);
        return true;
      }
      if (dirty) {
        logConflict('topup', local.id, { amount: local.amount, deleted_at: null },
          { amount: row.amount, deleted_at: row.deleted_at }, ['deleted_at']);
        return false;
      }
      parent.topups = parent.topups.filter(function (t) { return t.id !== local.id; });
      return true;
    }

    if (!dirty && serverNewer) {
      local.serverId = row.id;
      local.amount = Number(row.amount || 0);
      local.note = row.note || '';
      local.at = row.created_at;
      local.updatedAt = row.updated_at;
      return true;
    }

    if (!local.serverId) { local.serverId = row.id; return true; }
    return false;
  }

  function mergePurchaseRow(row) {
    var parent = findAdvanceByServerId(row.advance_id);
    if (!parent) return false;
    parent.purchases = parent.purchases || [];

    var local = null;
    parent.purchases.forEach(function (p) {
      if ((row.client_id && p.id === row.client_id) || p.serverId === row.id) local = p;
    });

    if (!local) {
      if (row.deleted_at || wasDeleted('purchase', row.client_id)) return false;
      parent.purchases.push({
        id: row.client_id || ('pur_' + String(row.id).slice(0, 8)),
        serverId: row.id,
        name: row.name || '',
        price: Number(row.price || 0),
        category: row.category || 'أخرى',
        createdAt: row.created_at,
        approvalState: row.approval_state || null,
        approvedBy: row.approved_by || null,
        approvedAt: row.approved_at || null,
        approvalNote: row.approval_note || null,
        updatedAt: row.updated_at
      });
      return true;
    }

    var dirty = isQueued('purchase', local.id);
    var serverNewer = !local.updatedAt || String(row.updated_at) > String(local.updatedAt);

    if (row.deleted_at) {
      var mineP = outboxEntry('purchase', local.id);
      if (mineP && mineP.op === 'delete') {
        parent.purchases = parent.purchases.filter(function (p) { return p.id !== local.id; });
        dequeue('purchase', local.id);
        return true;
      }
      if (dirty) {
        logConflict('purchase', local.id,
          { name: local.name, price: local.price, deleted_at: null },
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
      local.approvalState = row.approval_state || null;
      local.approvedBy = row.approved_by || null;
      local.approvedAt = row.approved_at || null;
      local.approvalNote = row.approval_note || null;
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

    var PUR_COLS = 'id,advance_id,name,price,category,created_at,deleted_at,updated_at,client_id,approval_state,approved_by,approved_at,approval_note';

    return Promise.all([
      rest('/rest/v1/advances?select=*&order=updated_at.asc' + q),
      rest('/rest/v1/purchases?select=' + PUR_COLS + '&order=updated_at.asc' + q),
      rest('/rest/v1/topups?select=*&order=updated_at.asc' + q)
    ]).then(function (res) {
      var advRows = res[0] || [];
      var purRows = res[1] || [];
      var topRows = res[2] || [];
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
      topRows.forEach(function (row) {
        if (mergeTopupRow(row)) changed = true;
        if (!newest || String(row.updated_at) > String(newest)) newest = row.updated_at;
      });

      meta.lastPullAt = newest;
      write(K.meta, meta);

      if (changed) {
        Store.save();
        try { document.dispatchEvent(new Event('ohda-synced')); } catch (e) { /* old webview */ }
      }
      return advRows.length + purRows.length + topRows.length;
    });
  }

  /* First sync after signing in on a device that already holds a register:
     send that register up instead of leaving it stranded on the phone. */
  function bootstrap() {
    var meta = read(K.meta, {});
    if (meta.bootstrapped) return Promise.resolve();
    return pull().then(function (pulled) {
      if (!pulled && (Store.DB.advances || []).length) {
        (Store.DB.advances || []).forEach(function (a) {
          enqueue('advance', a.id, 'upsert');
          (a.purchases || []).forEach(function (p) { enqueue('purchase', p.id, 'upsert'); });
        });
      }
      meta.bootstrapped = true;
      write(K.meta, meta);
      return pushAll();
    });
  }

  /* A receipt photo is the one heavy thing in the register, so a sync never
     carries it. When a thumbnail is needed and this device has not got it, ask
     for that single row's photo and keep it locally from then on. */
  function photoFor(advance, purchase) {
    if (!purchase || purchase.photo || !purchase.serverId || !session() || !navigator.onLine) {
      return Promise.resolve(null);
    }
    return rest('/rest/v1/purchases?select=photo&id=eq.' + purchase.serverId).then(function (rows) {
      var photo = rows && rows[0] && rows[0].photo;
      if (!photo) return null;
      purchase.photo = photo;
      Store.save();
      return photo;
    }).catch(function () { return null; });
  }

  /* ---------- the cycle ---------- */

  function syncNow() {
    if (state.busy) return Promise.resolve();
    if (!session()) { setStatus('signedout'); return Promise.resolve(); }
    if (!navigator.onLine) { setStatus('offline'); return Promise.resolve(); }

    state.busy = true;
    setStatus('syncing');

    var empty = (Store.DB.advances || []).length === 0 && pendingCount() === 0;

    return bootstrap()
      .then(function () { return empty ? pull().then(pushAll) : pushAll().then(pull); })
      .then(function () {
        state.lastError = '';
        var meta = read(K.meta, {});
        meta.lastSyncAt = nowISO();
        write(K.meta, meta);
        setStatus('idle');
      })
      .catch(function (err) {
        state.lastError = err && err.message ? err.message : String(err);
        setStatus('error');
      })
      .then(function () {
        state.busy = false;
        paint();
      });
  }

  function schedule(ms) {
    if (state.debounce) clearTimeout(state.debounce);
    state.debounce = setTimeout(function () {
      state.debounce = null;
      syncNow();
    }, ms || 2500);
  }

  /* ---------- status ---------- */

  function setStatus(s) { state.status = s; paint(); }

  function statusText() {
    if (!session()) return 'بدون حساب';
    if (state.status === 'syncing') return 'جارٍ المزامنة…';
    if (state.status === 'offline') return 'غير متصل';
    if (state.status === 'error') return 'تعذرت المزامنة';
    if (pendingCount()) return 'بانتظار الإرسال ' + pendingCount();
    return 'متزامن';
  }

  function paint() {
    var el = document.getElementById('syncPill');
    if (!el) return;
    if (!session()) { el.hidden = true; return; }
    el.hidden = false;
    el.textContent = statusText();
    el.setAttribute('data-tone',
      state.status === 'error' ? 'err' :
      (state.status === 'offline' || pendingCount()) ? 'warn' :
      state.status === 'syncing' ? 'busy' : 'ok');
  }

  /* ---------- account ---------- */

  function signIn(email, password) {
    return authCall('/auth/v1/token?grant_type=password', { email: email, password: password })
      .then(function (payload) {
        saveSession(payload);
        write(K.meta, {});
        return syncNow().then(function () { return true; });
      });
  }

  function signUp(email, password) {
    return authCall('/auth/v1/signup', { email: email, password: password })
      .then(function (payload) {
        if (payload && payload.access_token) {
          saveSession(payload);
          write(K.meta, {});
          return syncNow().then(function () { return true; });
        }
        throw new Error('تم إنشاء الحساب. أكّد البريد ثم سجّل الدخول.');
      });
  }

  function signOut() {
    clearSession();
    write(K.meta, {});
    setStatus('off');
  }

  function lastSyncAt() { return read(K.meta, {}).lastSyncAt || null; }
  function lastError() { return state.lastError; }

  /* ---------- wiring ---------- */

  function init() {
    if (!Store) return;
    Store.onChange(function () { if (session()) schedule(); });

    window.addEventListener('online', function () { if (session()) syncNow(); });
    window.addEventListener('offline', function () { if (session()) setStatus('offline'); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && session()) syncNow();
    });

    setStatus(session() ? 'idle' : 'off');
    if (session()) syncNow();

    if (state.timer) clearInterval(state.timer);
    state.timer = setInterval(function () {
      if (session() && document.visibilityState === 'visible') syncNow();
    }, SYNC_INTERVAL_MS);
  }

  global.Sync = {
    init: init,
    syncNow: syncNow,
    enqueue: enqueue,
    addTombstone: addTombstone,
    signIn: signIn,
    signUp: signUp,
    signOut: signOut,
    session: session,
    statusText: statusText,
    pending: pendingCount,
    conflicts: conflicts,
    photoFor: photoFor,
    lastSyncAt: lastSyncAt,
    lastError: lastError
  };
})(window);
