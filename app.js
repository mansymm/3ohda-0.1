/* ==========================================================================
   app.js — واجهة تطبيق عهدة
   ========================================================================== */
(function () {
  'use strict';

  var S = window.Store;
  var ui = { view: 'home', detailId: null, closedQuery: '' };

  /* ---------- helpers ---------- */

  function $(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function money(value) {
    var n = Number(value);
    if (!isFinite(n)) n = 0;
    return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  function dt(iso) {
    if (!iso) return '—';
    return S.fmtDate(iso) + ' ' + S.fmtTime(iso);
  }

  function dOnly(iso) {
    if (!iso) return '—';
    return S.fmtDate(iso) + ' ' + S.fmtTime(iso);
  }

  var toastTimer = null;
  function toast(message, isError) {
    var el = $('toast');
    el.textContent = message;
    el.className = 'toast' + (isError ? ' err' : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, isError ? 4200 : 2400);
  }

  function vibrate(ms) {
    try { if (navigator.vibrate) navigator.vibrate(ms || 18); } catch (e) {}
  }

  function isNative() {
    return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  }

  function plugin(name) {
    return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins[name]) || null;
  }

  /* ---------- sheet ---------- */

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

  function sheetHead(title) {
    return '<div class="sheet-head"><h2>' + esc(title) + '</h2>' +
      '<button type="button" class="icon-btn" data-act="close-sheet" aria-label="إغلاق">✕</button></div>';
  }

  /* ---------- file saving ---------- */

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var result = String(reader.result || '');
        resolve(result.slice(result.indexOf(',') + 1));
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  async function saveFile(blob, filename) {
    var Filesystem = plugin('Filesystem');
    var Share = plugin('Share');

    if (isNative() && Filesystem && Share) {
      try {
        var base64 = await blobToBase64(blob);
        var written = await Filesystem.writeFile({
          path: filename,
          data: base64,
          directory: 'CACHE',
          recursive: true
        });
        await Share.share({ title: filename, url: written.uri, dialogTitle: 'مشاركة الملف' });
        return true;
      } catch (err) {
        toast('تعذر تجهيز الملف', true);
        return false;
      }
    }

    try {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
      return true;
    } catch (err) {
      toast('تعذر تنزيل الملف', true);
      return false;
    }
  }

  /* ---------- rendering: home ---------- */

  function renderHome() {
    var open = S.openAdvances();
    var closed = S.closedAdvances();
    var totals = S.totals();

    $('homeSub').textContent = (S.DB.settings.companyName || 'سجل العهد والمصروفات');

    $('homeStats').innerHTML =
      '<div class="stat"><span class="stat-num">' + open.length + '</span><span class="stat-lbl">عدد العهد</span></div>' +
      '<div class="stat"><span class="stat-num">' + money(totals.openSpent) + '</span><span class="stat-lbl">المصروف</span></div>' +
      '<div class="stat"><span class="stat-num' + (totals.openRemaining < 0 ? ' neg' : '') + '">' +
        money(totals.openRemaining) + '</span><span class="stat-lbl">المتبقي</span></div>';

    $('openBadge').textContent = open.length;
    $('closedBadge').textContent = closed.length;

    $('openList').innerHTML = open.map(function (a) {
      var remaining = S.remaining(a);
      var spent = S.spent(a);
      var pct = S.percentUsed(a);
      var width = Math.max(0, Math.min(100, pct));
      return '<button type="button" class="adv-card" data-act="open-detail" data-id="' + a.id + '">' +
        '<div class="adv-top">' +
          '<span class="adv-no">عهدة رقم ' + esc(a.no) + '</span>' +
          '<span class="adv-money' + (remaining < 0 ? ' neg' : '') + '">' + money(remaining) + '</span>' +
        '</div>' +
        '<div class="adv-top" style="margin-top:2px">' +
          '<span class="adv-who">' + esc(a.recipient || 'بدون اسم') + (a.project ? ' · ' + esc(a.project) : '') + '</span>' +
          '<span class="adv-sub">' + money(spent) + ' من ' + money(a.amount) + '</span>' +
        '</div>' +
        '<div class="mini-progress"><span class="' + (pct > 100 ? 'over' : '') + '" style="width:' + width + '%"></span></div>' +
        '<div class="adv-sub">فتحت ' + dt(a.openedAt) + '</div>' +
      '</button>';
    }).join('');

    $('openEmpty').hidden = open.length > 0;

    var filtered = S.searchAdvances(closed, ui.closedQuery);
    $('closedList').innerHTML = filtered.map(function (a) {
      var remaining = S.remaining(a);
      return '<div class="adv-row">' +
        '<div class="adv-row-main">' +
          '<div class="adv-row-title">' +
            '<span class="adv-no">رقم ' + esc(a.no) + '</span>' +
            '<span class="adv-who">' + esc(a.recipient || 'بدون اسم') + '</span>' +
          '</div>' +
          '<div class="adv-row-meta">' + dt(a.openedAt) + ' ← ' + dt(a.closedAt) + '</div>' +
          '<div class="adv-row-money">المصروف ' + money(S.spent(a)) + ' · المتبقي ' +
            '<span class="' + (remaining < 0 ? 'neg' : '') + '">' + money(remaining) + '</span></div>' +
        '</div>' +
        '<button type="button" class="btn btn-outline btn-sm" data-act="open-detail" data-id="' + a.id + '">عرض</button>' +
      '</div>';
    }).join('');

    $('closedEmpty').hidden = filtered.length > 0;
    if (!filtered.length && closed.length) {
      $('closedEmpty').textContent = 'لا نتائج لهذا البحث.';
    } else {
      $('closedEmpty').textContent = 'لا توجد عهد مقفولة بعد.';
    }
  }

  /* ---------- rendering: detail ---------- */

  function renderDetail() {
    var advance = S.advanceById(ui.detailId);
    if (!advance) { showHome(); return; }

    var closed = S.isClosed(advance);
    var spent = S.spent(advance);
    var remaining = S.remaining(advance);
    var pct = S.percentUsed(advance);
    var width = Math.max(0, Math.min(100, pct));

    $('detailTitle').textContent = 'عهدة رقم ' + advance.no;

    var pill = $('detailPill');
    pill.hidden = false;
    pill.textContent = closed ? 'مقفولة' : 'مفتوحة';
    pill.className = 'pill' + (closed ? ' off' : '');

    var html = '';

    if (closed) {
      html += '<div class="closed-banner">🔒 العهدة مقفولة ومحفوظة — لا يمكن تعديلها</div>';
    }

    html += '<div class="card summary-card">' +
      '<div class="summary-label">المتبقي</div>' +
      '<div class="summary-value' + (remaining < 0 ? ' neg' : '') + '">' + money(remaining) + '</div>' +
      '<div class="progress"><span class="' + (pct > 100 ? 'over' : '') + '" style="width:' + width + '%"></span></div>' +
      '<div class="summary-spent"><span>المصروف ' + money(spent) + ' من ' + money(advance.amount) + '</span>' +
        '<span>' + Math.round(pct) + '%</span></div>' +
      '<div class="meta-rows">' +
        '<div><span>المستلم</span><b>' + esc(advance.recipient || '—') + '</b></div>' +
        '<div><span>المشروع</span><b>' + esc(advance.project || '—') + '</b></div>' +
        '<div><span>فتحت</span><b>' + dt(advance.openedAt) + '</b></div>' +
        '<div><span>قفلت</span><b>' + (advance.closedAt ? dt(advance.closedAt) : '—') + '</b></div>' +
      '</div>';

    var cats = S.categoryTotals(advance);
    if (cats.length) {
      html += '<div class="chips">' + cats.map(function (c) {
        return '<span class="chip">' + esc(c.category) + ': ' + money(c.total) + '</span>';
      }).join('') + '</div>';
    }
    html += '</div>';

    if (!closed) {
      html += '<div class="card">' +
        '<div class="card-head"><h2>إضافة صنف</h2></div>' +
        '<form id="addPurchaseForm" autocomplete="off">' +
          '<div class="field">' +
            '<label for="purName">اسم الصنف</label>' +
            '<input type="text" id="purName" placeholder="مثال: حجاب هاوس المحله 4005925" required />' +
          '</div>' +
          '<div class="grid-2">' +
            '<div class="field">' +
              '<label for="purPrice">السعر</label>' +
              '<input type="text" id="purPrice" inputmode="decimal" placeholder="0" required />' +
            '</div>' +
            '<div class="field">' +
              '<label for="purCategory">التصنيف</label>' +
              '<select id="purCategory">' + categoryOptions('أخرى') + '</select>' +
            '</div>' +
          '</div>' +
          '<button type="submit" class="btn btn-primary btn-block">خصم من العهدة</button>' +
        '</form>' +
      '</div>';
    }

    html += '<div class="card">' +
      '<div class="card-head"><h2>المشتريات (' + advance.purchases.length + ')</h2>' +
        (advance.purchases.length ? '<span class="adv-sub">' + money(spent) + '</span>' : '') +
      '</div>';

    if (!advance.purchases.length) {
      html += '<p class="empty">لم تُسجَّل مشتريات بعد.</p>';
    } else {
      html += '<div class="purchase-list">' + advance.purchases.slice().sort(function (a, b) {
        return String(b.createdAt).localeCompare(String(a.createdAt));
      }).map(function (p) {
        return '<div class="purchase">' +
          '<div class="purchase-main">' +
            '<div class="purchase-name">' + esc(p.name) + '</div>' +
            '<div class="purchase-meta">' + esc(p.category) + ' · ' + dt(p.createdAt) + '</div>' +
          '</div>' +
          '<div class="purchase-side">' +
            '<span class="purchase-price">' + money(p.price) + '</span>' +
            (closed ? '' :
              '<button type="button" class="icon-action" data-act="edit-purchase" data-id="' + p.id + '" title="تعديل">✏️</button>' +
              '<button type="button" class="icon-action del" data-act="del-purchase" data-id="' + p.id + '" title="حذف">✕</button>') +
          '</div>' +
        '</div>';
      }).join('') + '</div>';
    }
    html += '</div>';

    html += '<div class="actions">' +
      '<button type="button" class="btn btn-primary" data-act="print">🖨️ طباعة A5</button>' +
      '<button type="button" class="btn btn-outline" data-act="excel">📥 تنزيل Excel</button>' +
      '<button type="button" class="btn btn-outline full" data-act="whatsapp">مشاركة واتساب</button>' +
      (closed ? '' : '<button type="button" class="btn btn-danger-line full" data-act="close-advance">قفل العهدة</button>') +
    '</div>';

    if (!closed && !advance.purchases.length) {
      html += '<button type="button" class="btn btn-ghost btn-block" data-act="delete-advance">حذف العهدة الفارغة</button>';
    }

    $('detailBody').innerHTML = html;
  }

  function categoryOptions(selected) {
    return S.categories().map(function (c) {
      return '<option value="' + esc(c) + '"' + (c === selected ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('') + '<option value="__new">＋ تصنيف جديد…</option>';
  }

  /* ---------- navigation ---------- */

  function showHome() {
    ui.view = 'home';
    ui.detailId = null;
    $('view-home').classList.add('active');
    $('view-detail').classList.remove('active');
    renderHome();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function showDetail(id) {
    ui.view = 'detail';
    ui.detailId = id;
    $('view-home').classList.remove('active');
    $('view-detail').classList.add('active');
    renderDetail();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function refresh() {
    if (ui.view === 'detail') renderDetail();
    renderHome();
  }

  /* ---------- new advance ---------- */

  function openNewAdvanceSheet() {
    openSheet(
      sheetHead('فتح عهدة') +
      '<div class="sheet-card">' +
        '<form id="newAdvanceForm" autocomplete="off">' +
          '<div class="grid-2">' +
            '<div class="field">' +
              '<label for="newNo">رقم العهدة</label>' +
              '<input type="text" id="newNo" value="' + esc(S.nextNo()) + '" required />' +
            '</div>' +
            '<div class="field">' +
              '<label for="newAmount">مبلغ العهدة</label>' +
              '<input type="text" id="newAmount" inputmode="decimal" placeholder="1000" required />' +
            '</div>' +
          '</div>' +
          '<div class="field">' +
            '<label for="newRecipient">اسم المستلم (اختياري)</label>' +
            '<input type="text" id="newRecipient" />' +
          '</div>' +
          '<div class="field">' +
            '<label for="newProject">المشروع (اختياري)</label>' +
            '<input type="text" id="newProject" />' +
          '</div>' +
          '<button type="submit" class="btn btn-primary btn-block">بدء العهدة</button>' +
        '</form>' +
      '</div>'
    );
    setTimeout(function () { var el = $('newAmount'); if (el) el.focus(); }, 60);
  }

  function submitNewAdvance(form) {
    var result = S.createAdvance({
      no: $('newNo').value,
      amount: $('newAmount').value,
      recipient: $('newRecipient').value,
      project: $('newProject').value
    });
    if (!result.ok) { toast(result.error, true); return; }
    closeSheet();
    vibrate();
    showDetail(result.advance.id);
  }

  /* ---------- purchases ---------- */

  function submitPurchase(form) {
    var advance = S.advanceById(ui.detailId);
    if (!advance) return;

    var category = $('purCategory').value;
    if (category === '__new') {
      var name = window.prompt('اسم التصنيف الجديد');
      if (!name) { $('purCategory').value = 'أخرى'; return; }
      var added = S.addCategory(name);
      if (!added.ok) { toast(added.error, true); return; }
      category = added.category;
    }

    var result = S.addPurchase(advance.id, {
      name: $('purName').value,
      price: $('purPrice').value,
      category: category
    });

    if (!result.ok) { toast(result.error, true); return; }

    vibrate();
    renderDetail();
    var nameInput = $('purName');
    var priceInput = $('purPrice');
    if (nameInput) nameInput.focus();
    if (priceInput) priceInput.value = '';
    renderHome();
    toast('تم خصم ' + money(result.purchase.price) + ' من العهدة');
  }

  function editPurchaseSheet(purchaseId) {
    var advance = S.advanceById(ui.detailId);
    if (!advance) return;
    var purchase = advance.purchases.filter(function (p) { return p.id === purchaseId; })[0];
    if (!purchase) return;

    openSheet(
      sheetHead('تعديل صنف') +
      '<div class="sheet-card">' +
        '<form id="editPurchaseForm" data-id="' + purchase.id + '" autocomplete="off">' +
          '<div class="field">' +
            '<label for="editName">اسم الصنف</label>' +
            '<input type="text" id="editName" value="' + esc(purchase.name) + '" required />' +
          '</div>' +
          '<div class="grid-2">' +
            '<div class="field">' +
              '<label for="editPrice">السعر</label>' +
              '<input type="text" id="editPrice" inputmode="decimal" value="' + esc(purchase.price) + '" required />' +
            '</div>' +
            '<div class="field">' +
              '<label for="editCategory">التصنيف</label>' +
              '<select id="editCategory">' + categoryOptions(purchase.category) + '</select>' +
            '</div>' +
          '</div>' +
          '<button type="submit" class="btn btn-primary btn-block">حفظ التعديل</button>' +
        '</form>' +
      '</div>'
    );
  }

  function submitEditPurchase(form) {
    var advance = S.advanceById(ui.detailId);
    if (!advance) return;
    var category = $('editCategory').value;
    if (category === '__new') {
      var name = window.prompt('اسم التصنيف الجديد');
      if (!name) { $('editCategory').value = advance.purchases[0] ? advance.purchases[0].category : 'أخرى'; return; }
      var added = S.addCategory(name);
      if (!added.ok) { toast(added.error, true); return; }
      category = added.category;
    }
    var result = S.updatePurchase(advance.id, form.getAttribute('data-id'), {
      name: $('editName').value,
      price: $('editPrice').value,
      category: category
    });
    if (!result.ok) { toast(result.error, true); return; }
    closeSheet();
    refresh();
    toast('تم تعديل الصنف');
  }

  function confirmDialog(title, text, okLabel, danger, onOk) {
    openSheet(
      sheetHead(title) +
      '<div class="sheet-card">' +
        '<p style="font-size:15px;color:var(--ink-soft);margin-bottom:16px">' + esc(text) + '</p>' +
        '<div class="grid-2">' +
          '<button type="button" class="btn btn-outline" data-act="close-sheet">إلغاء</button>' +
          '<button type="button" class="btn ' + (danger ? 'btn-danger-line' : 'btn-primary') + '" id="confirmOk">' + esc(okLabel) + '</button>' +
        '</div>' +
      '</div>'
    );
    setTimeout(function () {
      var btn = $('confirmOk');
      if (btn) btn.onclick = function () { closeSheet(); onOk(); };
    }, 30);
  }

  function closeAdvanceFlow() {
    var advance = S.advanceById(ui.detailId);
    if (!advance) return;
    var remaining = S.remaining(advance);
    confirmDialog(
      'قفل العهدة',
      'سيتم قفل عهدة رقم ' + advance.no + ' ومنع أي تعديل عليها. المصروف ' + money(S.spent(advance)) +
        ' والمتبقي ' + money(remaining) + '.',
      'قفل العهدة',
      false,
      function () {
        var result = S.closeAdvance(advance.id);
        if (!result.ok) { toast(result.error, true); return; }
        vibrate();
        refresh();
        toast('تم قفل العهدة');
      }
    );
  }

  function deleteAdvanceFlow() {
    var advance = S.advanceById(ui.detailId);
    if (!advance) return;
    confirmDialog('حذف العهدة', 'سيتم حذف عهدة رقم ' + advance.no + ' نهائياً.', 'حذف', true, function () {
      var result = S.deleteAdvance(advance.id);
      if (!result.ok) { toast(result.error, true); return; }
      showHome();
      toast('تم حذف العهدة');
    });
  }

  /* ---------- print (A5) ---------- */

  function timeDate(iso) {
    if (!iso) return '—';
    return S.fmtTime(iso) + ' ' + S.fmtDate(iso);
  }

  function buildReceiptHtml(advance) {
    var settings = S.DB.settings;
    var spent = S.spent(advance);
    var remaining = S.remaining(advance);
    var closed = S.isClosed(advance);

    var rows = advance.purchases.slice().sort(function (a, b) {
      return String(a.createdAt).localeCompare(String(b.createdAt));
    }).map(function (p, i) {
      return '<tr>' +
        '<td class="c-no">' + (i + 1) + '</td>' +
        '<td class="c-name">' + esc(p.name) + '</td>' +
        '<td class="c-cat">' + esc(p.category) + '</td>' +
        '<td class="c-time">' + dt(p.createdAt) + '</td>' +
        '<td class="c-price">' + money(p.price) + '</td>' +
      '</tr>';
    }).join('');

    var cats = S.categoryTotals(advance).map(function (c) {
      return esc(c.category) + ' (' + money(c.total) + ')';
    }).join('  ·  ');

    var company = settings.companyName
      ? '<div class="co">' + esc(settings.companyName) + '</div>'
      : '';
    var footerNote = settings.footerNote
      ? '<div class="note">' + esc(settings.footerNote) + '</div>'
      : '';
    var printedAt = 'طبع بتاريخ: ' + S.fmtTime(new Date().toISOString()) + ' ' + S.fmtDate(new Date().toISOString());

    return '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8" />' +
      '<title>بيان تصفية عهدة نقدية - ' + esc(advance.no) + '</title>' +
      '<style>' +
      '@page { size: A5 portrait; margin: 9mm 9mm 8mm 9mm; }' +
      '* { box-sizing: border-box; }' +
      'html, body { margin:0; padding:0; }' +
      'body { font-family: "Noto Naskh Arabic", "Segoe UI", Tahoma, sans-serif; color:#000; font-size:9.5pt; line-height:1.45; }' +
      '.co { text-align:center; font-size:11pt; font-weight:700; margin-bottom:5px; }' +
      '.head { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; border:1px solid #000; padding:6px 9px; }' +
      '.head .titles { flex:1; }' +
      '.head h1 { font-size:13pt; font-weight:800; margin:0; letter-spacing:-.2px; }' +
      '.head .no { font-size:9.5pt; margin-top:2px; }' +
      '.status { border:1px solid #000; border-radius:3px; padding:2px 9px; font-size:9pt; font-weight:700; white-space:nowrap; }' +
      'table { width:100%; border-collapse:collapse; }' +
      '.info { margin-top:-1px; }' +
      '.info td { border:1px solid #000; padding:4px 9px; font-size:9.5pt; }' +
      '.items { margin-top:6px; }' +
      '.items th, .items td { border:1px solid #000; padding:3px 7px; font-size:9pt; }' +
      '.items th { background:#f0f0f0; font-weight:700; text-align:right; }' +
      '.items td { text-align:right; }' +
      '.items .c-no { width:7%; text-align:center; font-variant-numeric:tabular-nums; }' +
      '.items .c-name { width:45%; }' +
      '.items .c-cat { width:14%; text-align:center; }' +
      '.items .c-time { width:18%; text-align:center; font-variant-numeric:tabular-nums; white-space:nowrap; }' +
      '.items .c-price { width:16%; text-align:left; font-weight:700; font-variant-numeric:tabular-nums; padding-left:9px; }' +
      '.totals { margin-top:6px; }' +
      '.totals td { border:1px solid #000; padding:4px 9px; font-size:9.5pt; }' +
      '.totals .lbl { background:#f7f7f7; font-weight:700; width:70%; }' +
      '.totals .val { width:30%; text-align:left; font-weight:700; font-variant-numeric:tabular-nums; }' +
      '.totals tr.strong td { font-size:11pt; }' +
      '.dist { margin-top:6px; border:1px dashed #000; padding:4px 9px; font-size:9pt; }' +
      '.sign { display:flex; justify-content:space-between; gap:40px; margin-top:26px; font-size:9.5pt; }' +
      '.sign div { flex:1; text-align:center; }' +
      '.sign .line { border-top:1px solid #000; margin-bottom:4px; height:26px; }' +
      '.stamp { margin-top:14px; text-align:center; font-size:8.5pt; color:#333; }' +
      '.note { margin-top:4px; text-align:center; font-size:8.5pt; color:#333; }' +
      '</style></head><body>' +
      company +
      '<div class="head">' +
        '<div class="titles">' +
          '<h1>بيان تصفية عهدة نقدية</h1>' +
          '<div class="no">رقم العهدة: ' + esc(advance.no) + '</div>' +
        '</div>' +
        '<span class="status">' + (closed ? 'مقفولة' : 'مفتوحة') + '</span>' +
      '</div>' +
      '<table class="info"><tbody>' +
        '<tr>' +
          '<td>المستلم: ' + esc(advance.recipient || '—') + '</td>' +
          '<td>المشروع: ' + esc(advance.project || '—') + '</td>' +
        '</tr>' +
        '<tr>' +
          '<td>وقت البداية: ' + dt(advance.openedAt) + '</td>' +
          '<td>وقت الإقفال: ' + (advance.closedAt ? dt(advance.closedAt) : 'لم تُقفل بعد') + '</td>' +
        '</tr>' +
      '</tbody></table>' +
      '<table class="items"><thead><tr>' +
        '<th class="c-no">م</th><th class="c-name">اسم الصنف</th><th class="c-cat">التصنيف</th>' +
        '<th class="c-time">الوقت</th><th class="c-price">السعر</th>' +
      '</tr></thead><tbody>' +
        (rows || '<tr><td colspan="5" style="text-align:center">لا توجد مشتريات</td></tr>') +
      '</tbody></table>' +
      '<table class="totals"><tbody>' +
        '<tr><td class="lbl">المبلغ الأساسي للعهدة</td><td class="val">' + money(advance.amount) + '</td></tr>' +
        '<tr><td class="lbl">إجمالي المنصرف (' + advance.purchases.length + ' صنف)</td><td class="val">' + money(spent) + '</td></tr>' +
        '<tr class="strong"><td class="lbl">المتبقي من العهدة</td><td class="val">' + money(remaining) + '</td></tr>' +
      '</tbody></table>' +
      (cats ? '<div class="dist">توزيع المصروفات: ' + cats + '</div>' : '') +
      '<div class="sign">' +
        '<div><div class="line"></div>توقيع مستلم العهدة</div>' +
        '<div><div class="line"></div>توقيع المراجع / الاعتماد</div>' +
      '</div>' +
      '<div class="stamp">' + printedAt + '</div>' +
      footerNote +
      '</body></html>';
  }

  async function printReceipt() {
    var advance = S.advanceById(ui.detailId);
    if (!advance) return;
    var html = buildReceiptHtml(advance);

    var Printer = plugin('Printer');
    if (isNative() && Printer && Printer.printHtml) {
      try {
        await Printer.printHtml({ name: 'عهدة ' + advance.no, html: html });
        return;
      } catch (err) {
        toast('تعذر فتح الطباعة، جاري تجهيز ملف بدلاً منها', true);
      }
    }

    try {
      var frame = document.createElement('iframe');
      frame.style.position = 'fixed';
      frame.style.right = '-10000px';
      frame.style.width = '0';
      frame.style.height = '0';
      document.body.appendChild(frame);
      var doc = frame.contentWindow.document;
      doc.open();
      doc.write(html);
      doc.close();
      setTimeout(function () {
        try {
          frame.contentWindow.focus();
          frame.contentWindow.print();
        } catch (e) {
          toast('الطباعة غير متاحة على هذا الجهاز', true);
        }
        setTimeout(function () { frame.remove(); }, 4000);
      }, 250);
    } catch (err) {
      toast('الطباعة غير متاحة على هذا الجهاز', true);
    }
  }

  /* ---------- Excel ---------- */

  function workbookForAdvance(advance) {
    var XLSX = window.XLSX;
    var wb = XLSX.utils.book_new();

    var summary = [
      ['رقم العهدة', advance.no],
      ['المستلم', advance.recipient || ''],
      ['المشروع', advance.project || ''],
      ['وقت فتح العهدة', dt(advance.openedAt)],
      ['وقت قفل العهدة', advance.closedAt ? dt(advance.closedAt) : 'لم تُقفل بعد'],
      ['المبلغ الأساسي', advance.amount],
      ['إجمالي المصروف', S.spent(advance)],
      ['المتبقي', S.remaining(advance)]
    ];
    var wsSummary = XLSX.utils.aoa_to_sheet(summary);
    wsSummary['!cols'] = [{ wch: 20 }, { wch: 22 }];

    var rows = advance.purchases.map(function (p, i) {
      return {
        'م': i + 1,
        'الصنف': p.name,
        'التصنيف': p.category,
        'السعر': p.price,
        'وقت التسجيل': dt(p.createdAt)
      };
    });
    var ws = XLSX.utils.json_to_sheet(rows, {
      header: ['م', 'الصنف', 'التصنيف', 'السعر', 'وقت التسجيل']
    });
    ws['!cols'] = [{ wch: 5 }, { wch: 34 }, { wch: 12 }, { wch: 10 }, { wch: 18 }];

    XLSX.utils.book_append_sheet(wb, wsSummary, 'ملخص');
    XLSX.utils.book_append_sheet(wb, ws, 'المشتريات');
    return wb;
  }

  async function exportExcel() {
    var advance = S.advanceById(ui.detailId);
    if (!advance) return;
    try {
      var XLSX = window.XLSX;
      var wb = workbookForAdvance(advance);
      var out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      var blob = new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      var ok = await saveFile(blob, 'عهدة-' + advance.no + '.xlsx');
      if (ok) toast('تم تجهيز ملف Excel');
    } catch (err) {
      toast('تعذر إنشاء ملف Excel', true);
    }
  }

  /* ---------- WhatsApp ---------- */

  function shareText(advance) {
    var lines = [];
    lines.push('عهدة رقم ' + advance.no);
    if (advance.recipient) lines.push('المستلم: ' + advance.recipient);
    if (advance.project) lines.push('المشروع: ' + advance.project);
    lines.push('المبلغ: ' + money(advance.amount));
    lines.push('المصروف: ' + money(S.spent(advance)));
    lines.push('المتبقي: ' + money(S.remaining(advance)));
    lines.push('');
    lines.push('المشتريات (' + advance.purchases.length + '):');
    advance.purchases.forEach(function (p, i) {
      lines.push((i + 1) + '. ' + p.name + ' — ' + money(p.price) + ' (' + p.category + ')');
    });
    return lines.join('\n');
  }

  async function shareWhatsApp() {
    var advance = S.advanceById(ui.detailId);
    if (!advance) return;
    var text = shareText(advance);

    var Share = plugin('Share');
    if (isNative() && Share) {
      try {
        await Share.share({ text: text, dialogTitle: 'مشاركة العهدة' });
        return;
      } catch (err) { /* fall through */ }
    }

    if (navigator.share) {
      try { await navigator.share({ text: text }); return; } catch (err) { /* fall through */ }
    }

    try {
      await navigator.clipboard.writeText(text);
      toast('تم نسخ تفاصيل العهدة');
      window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
    } catch (err) {
      window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
    }
  }

  /* ---------- import from the old app ---------- */

  function openImportPreview(parsed, fileName) {
    var plan = window.OhdaImport.planImport(parsed, S.DB.advances);
    var items = plan.items;

    var rows = items.map(function (item) {
      var a = item.advance;
      return '<tr class="' + (item.status === 'new' ? '' : 'skip') + '">' +
        '<td>' + esc(a.no) + '</td>' +
        '<td>' + esc(a.recipient || '—') + '</td>' +
        '<td>' + a.purchases.length + '</td>' +
        '<td class="num">' + money(item.spent) + '</td>' +
        '<td class="num">' + money(item.remaining) + '</td>' +
        '<td class="num' + (item.mismatch ? ' warn' : '') + '">' +
          (item.status === 'exists' ? 'موجودة' : (item.status === 'duplicate' ? 'مكررة' : 'جديدة')) +
          (item.mismatch ? ' ⚠' : '') +
        '</td>' +
      '</tr>';
    }).join('');

    var warnings = parsed.warnings.length
      ? '<div class="hint" style="margin-top:10px">' + parsed.warnings.slice(0, 6).map(esc).join('<br>') + '</div>'
      : '';

    var mismatchNote = plan.totals.mismatches
      ? '<p class="hint" style="color:#8a5a12">⚠ في ' + plan.totals.mismatches + ' عهدة لا يساوي المجموع المحسوب الرقم المطبوع في الشيت. راجعها بعد الاستيراد.</p>'
      : '';

    openSheet(
      sheetHead('مراجعة الاستيراد') +
      '<div class="sheet-card">' +
        '<div class="import-summary">' +
          '<span>عهد جديدة: <b>' + plan.totals.newAdvances + '</b></span>' +
          '<span>سيتم تجاهلها: <b>' + plan.totals.skipped + '</b></span>' +
          '<span>مشتريات: <b>' + plan.totals.purchases + '</b></span>' +
          '<span>إجمالي المصروف: <b>' + money(plan.totals.spent) + '</b></span>' +
        '</div>' +
        '<table class="import-table">' +
          '<thead><tr><th>رقم</th><th>المستلم</th><th>أصناف</th><th>المصروف</th><th>المتبقي</th><th>الحالة</th></tr></thead>' +
          '<tbody>' + rows + '</tbody>' +
        '</table>' +
        mismatchNote +
        warnings +
        '<p class="hint">الاستيراد لا يكرر شيئاً: العهدة الموجودة بنفس الرقم ونفس وقت الفتح تُتجاهل.</p>' +
      '</div>' +
      '<button type="button" class="btn btn-primary btn-block" id="confirmImport"' +
        (plan.totals.newAdvances ? '' : ' disabled') + '>' +
        (plan.totals.newAdvances ? 'استيراد ' + plan.totals.newAdvances + ' عهدة' : 'لا يوجد جديد للاستيراد') +
      '</button>'
    );

    setTimeout(function () {
      var btn = $('confirmImport');
      if (!btn) return;
      btn.onclick = function () {
        var toImport = items.filter(function (i) { return i.status === 'new'; }).map(function (i) { return i.advance; });
        var result = S.importMany(toImport);
        if (!result.ok) {
          toast(result.quota ? 'مساحة التخزين ممتلئة' : 'تعذر الاستيراد', true);
          return;
        }
        closeSheet();
        refresh();
        toast('تم استيراد ' + result.added + ' عهدة');
      };
    }, 40);
  }

  function handleImportFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = window.OhdaImport.parseWorkbook(window.XLSX, reader.result);
        if (!parsed.advances.length) {
          toast('لم أجد عهداً في هذا الملف', true);
          return;
        }
        openImportPreview(parsed, file.name);
      } catch (err) {
        toast('تعذر قراءة الملف', true);
      }
    };
    reader.onerror = function () { toast('تعذر قراءة الملف', true); };
    reader.readAsArrayBuffer(file);
  }

  /* ---------- settings ---------- */

  function openSettingsSheet() {
    var s = S.DB.settings;
    openSheet(
      sheetHead('الإعدادات') +
      '<div class="sheet-card">' +
        '<div class="field">' +
          '<label for="setCompany">اسم الشركة أو المكتب (يظهر أعلى المحضر)</label>' +
          '<input type="text" id="setCompany" value="' + esc(s.companyName) + '" />' +
        '</div>' +
        '<div class="field">' +
          '<label for="setFooter">ملاحظة أسفل المحضر (اختياري)</label>' +
          '<input type="text" id="setFooter" value="' + esc(s.footerNote) + '" />' +
        '</div>' +
        '<button type="button" class="btn btn-primary btn-block" id="saveSettings">حفظ</button>' +
      '</div>' +
      '<div class="sheet-card">' +
        '<div class="card-head"><h2>البيانات</h2></div>' +
        '<button type="button" class="btn btn-outline btn-block" data-act="import-excel" style="margin-bottom:8px">استيراد عهد من التطبيق القديم (Excel)</button>' +
        '<div class="grid-2">' +
          '<button type="button" class="btn btn-outline" data-act="export-json">تصدير نسخة JSON</button>' +
          '<button type="button" class="btn btn-outline" data-act="import-json">استعادة نسخة JSON</button>' +
        '</div>' +
      '</div>' +
      '<p class="hint" style="text-align:center">عهدة 1.0.0</p>'
    );

    setTimeout(function () {
      var btn = $('saveSettings');
      if (!btn) return;
      btn.onclick = function () {
        var result = S.saveSettings({
          companyName: $('setCompany').value,
          footerNote: $('setFooter').value
        });
        if (!result.ok) { toast('تعذر الحفظ', true); return; }
        closeSheet();
        renderHome();
        toast('تم حفظ الإعدادات');
      };
    }, 40);
  }

  async function exportBackup() {
    var payload = S.backupObject();
    var text = JSON.stringify(payload, null, 2);
    var blob = new Blob([text], { type: 'application/json' });
    var stamp = S.fmtDate(new Date().toISOString()).replace(/\//g, '-');
    var ok = await saveFile(blob, 'عهدة-نسخة-' + stamp + '.json');
    if (ok) toast('تم تجهيز النسخة الاحتياطية');
  }

  function handleBackupFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var payload = JSON.parse(String(reader.result));
        var result = S.restoreObject(payload, 'replace');
        if (!result.ok) { toast(result.error || 'تعذر الاستعادة', true); return; }
        refresh();
        toast('تمت استعادة ' + result.count + ' عهدة');
      } catch (err) {
        toast('ملف غير صالح', true);
      }
    };
    reader.readAsText(file);
  }

  /* exposed for the test harness only */
  window.OhdaDebug = { buildReceiptHtml: buildReceiptHtml, shareText: shareText };

  /* ---------- events ---------- */

  document.addEventListener('click', function (event) {
    var target = event.target.closest('[data-act]');
    if (!target) return;
    var act = target.getAttribute('data-act');
    var id = target.getAttribute('data-id');

    switch (act) {
      case 'open-detail': showDetail(id); break;
      case 'close-sheet': closeSheet(); break;
      case 'edit-purchase': editPurchaseSheet(id); break;
      case 'del-purchase': {
        var advance = S.advanceById(ui.detailId);
        var purchase = advance && advance.purchases.filter(function (p) { return p.id === id; })[0];
        confirmDialog('حذف صنف', 'سيتم حذف "' + (purchase ? purchase.name : '') + '" من العهدة.', 'حذف', true, function () {
          var result = S.deletePurchase(ui.detailId, id);
          if (!result.ok) { toast(result.error, true); return; }
          refresh();
          toast('تم حذف الصنف');
        });
        break;
      }
      case 'close-advance': closeAdvanceFlow(); break;
      case 'delete-advance': deleteAdvanceFlow(); break;
      case 'print': printReceipt(); break;
      case 'excel': exportExcel(); break;
      case 'whatsapp': shareWhatsApp(); break;
      case 'import-excel': $('fileImport').click(); break;
      case 'export-json': exportBackup(); break;
      case 'import-json': $('fileBackup').click(); break;
      default: break;
    }
  });

  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (!form || !form.id) return;
    if (form.id === 'newAdvanceForm') {
      event.preventDefault();
      submitNewAdvance(form);
    } else if (form.id === 'addPurchaseForm') {
      event.preventDefault();
      submitPurchase(form);
    } else if (form.id === 'editPurchaseForm') {
      event.preventDefault();
      submitEditPurchase(form);
    }
  });

  document.addEventListener('DOMContentLoaded', function () {
    $('btnOpenAdvance').addEventListener('click', openNewAdvanceSheet);
    $('btnBack').addEventListener('click', showHome);
    $('btnSettings').addEventListener('click', openSettingsSheet);

    $('closedSearch').addEventListener('input', function () {
      ui.closedQuery = this.value;
      renderHome();
    });

    $('overlay').addEventListener('click', function (event) {
      if (event.target === this) closeSheet();
    });

    $('fileImport').addEventListener('change', function () {
      handleImportFile(this.files && this.files[0]);
      this.value = '';
    });

    $('fileBackup').addEventListener('change', function () {
      handleBackupFile(this.files && this.files[0]);
      this.value = '';
    });

    S.load();
    showHome();

    if ('serviceWorker' in navigator && !isNative() && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    }
  });
})();
