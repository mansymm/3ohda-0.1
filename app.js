/* ==========================================================================
   app.js — واجهة تطبيق عهدة
   ========================================================================== */
(function () {
  'use strict';

  var S = window.Store;
  var ui = { view: 'home', detailId: null, query: '', filter: 'all', captureAdvanceId: null, skippedAuth: false };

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

  /* ---------- receipt photos ---------- */

  /* A phone camera photo is 3-5 MB. Shrink it on the device before it is
     stored, so a year of receipts does not fill the database: 1000px on the
     long edge at JPEG 0.55 lands around 60-90 KB, which is still readable for
     an amount and a VAT line. If it is still heavy, step down once more. */
  function shrinkImage(file, maxSide, quality) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () {
        try {
          var scale = Math.min(1, maxSide / Math.max(img.width, img.height));
          var w = Math.max(1, Math.round(img.width * scale));
          var h = Math.max(1, Math.round(img.height * scale));
          var canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          URL.revokeObjectURL(url);
          resolve(canvas.toDataURL('image/jpeg', quality));
        } catch (e) { URL.revokeObjectURL(url); reject(e); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      img.src = url;
    });
  }

  function preparePhoto(file) {
    return shrinkImage(file, 1000, 0.55).then(function (dataUrl) {
      if (dataUrl.length > 190000) return shrinkImage(file, 800, 0.45);
      return dataUrl;
    });
  }

  function openPhotoViewer(dataUrl, title) {
    openSheet(
      sheetHead(title || 'صورة الفاتورة') +
      '<div class="sheet-card"><img src="' + dataUrl + '" alt="فاتورة" style="width:100%;border-radius:12px" /></div>'
    );
  }

  /* ---------- rendering: home ---------- */

  function renderHome() {
    var totals = S.totals();
    var open = S.openAdvances();
    var closed = S.closedAdvances();

    $('homeSub').textContent = (S.DB.settings.companyName || 'سجل العهد والمصروفات');

    $('homeStats').innerHTML =
      '<div class="stat"><span class="stat-num">' + open.length + '</span><span class="stat-lbl">عهد مفتوحة</span></div>' +
      '<div class="stat"><span class="stat-num">' + money(totals.openSpent) + '</span><span class="stat-lbl">المصروف</span></div>' +
      '<div class="stat"><span class="stat-num' + (totals.openRemaining < 0 ? ' neg' : '') + '">' +
        money(totals.openRemaining) + '</span><span class="stat-lbl">المتبقي</span></div>';

    var base = ui.filter === 'open' ? open : (ui.filter === 'closed' ? closed : S.DB.advances.slice());
    var list = S.searchAdvances(base, ui.query);

    $('advBadge').textContent = list.length;
    $('advList').innerHTML = list.map(advanceCard).join('');
    $('advEmpty').hidden = list.length > 0;
    if (!list.length) {
      $('advEmpty').textContent = ui.query ? 'لا نتائج لهذا البحث.' :
        (ui.filter === 'closed' ? 'لا توجد عهد مقفولة بعد.' :
          (ui.filter === 'open' ? 'لا توجد عهد مفتوحة.' : 'لا توجد عهد بعد. اضغط «فتح عهدة جديدة» للبدء.'));
    }
  }

  function advanceCard(a) {
    var isClosed = S.isClosed(a);
    var remaining = S.remaining(a);
    var spent = S.spent(a);
    var pct = S.percentUsed(a);
    var width = Math.max(0, Math.min(100, pct));
    return '<button type="button" class="adv-card' + (isClosed ? ' adv-closed' : '') + '" data-act="open-detail" data-id="' + a.id + '">' +
      '<div class="adv-top">' +
        '<span class="adv-no">عهدة رقم ' + esc(a.no) + '</span>' +
        '<span class="adv-money' + (remaining < 0 ? ' neg' : '') + '">' + money(remaining) + '</span>' +
      '</div>' +
      '<div class="adv-top" style="margin-top:2px">' +
        '<span class="adv-who">' + esc(a.recipient || 'بدون اسم') + (a.project ? ' · ' + esc(a.project) : '') + '</span>' +
        '<span class="adv-sub">' + money(spent) + ' من ' + money(a.amount) + '</span>' +
      '</div>' +
      '<div class="mini-progress"><span class="' + (pct > 100 ? 'over' : '') + '" style="width:' + width + '%"></span></div>' +
      '<div class="adv-foot">' +
        '<span class="status-tag ' + (isClosed ? 'closed' : 'open') + '">' + (isClosed ? 'مقفولة' : 'مفتوحة') + '</span>' +
        '<span class="adv-sub">' + (isClosed ? ('قفلت ' + dt(a.closedAt)) : ('فتحت ' + dt(a.openedAt))) + '</span>' +
      '</div>' +
    '</button>';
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

    var pending = advance.purchases.filter(function (p) { return !p.approvalState; }).length;
    var html = '';

    if (closed) {
      html += '<div class="closed-banner">🔒 العهدة مقفولة ومحفوظة — لا يمكن تعديلها</div>';
    }

    html += '<div class="card summary-card">' +
      '<div class="summary-label">المتبقي</div>' +
      '<div class="summary-value' + (remaining < 0 ? ' neg' : '') + '">' + money(remaining) + '</div>' +
      '<div class="progress"><span class="' + (pct > 100 ? 'over' : '') + '" style="width:' + width + '%"></span></div>' +
      '<div class="summary-spent"><span>المصروف ' + money(spent) + ' من ' + money(S.advanceTotal(advance)) + '</span>' +
        '<span>' + Math.round(pct) + '%</span></div>' +
      '<div class="meta-rows">' +
        '<div><span>المستلم</span><b>' + esc(advance.recipient || '—') + '</b></div>' +
        '<div><span>المشروع</span><b>' + esc(advance.project || '—') + '</b></div>' +
        (advance.holder ? '<div><span>الحامل</span><b>' + esc(advance.holder) + '</b></div>' : '') +
        (advance.approver ? '<div><span>المعتمد</span><b>' + esc(advance.approver) + '</b></div>' : '') +
        '<div><span>فتحت</span><b>' + dt(advance.openedAt) + '</b></div>' +
        '<div><span>قفلت</span><b>' + (advance.closedAt ? dt(advance.closedAt) : '—') + '</b></div>' +
        (advance.closedAt && advance.closedBy ? '<div><span>قفلها</span><b>' + esc(advance.closedBy) + '</b></div>' : '') +
        (S.topupTotal(advance) > 0 ? '<div><span>المبلغ الأساسي</span><b>' + money(advance.amount) + '</b></div>' +
          '<div><span>مبالغ مضافة</span><b>' + money(S.topupTotal(advance)) + '</b></div>' : '') +
      '</div>';

    var cats = S.categoryTotals(advance);
    if (cats.length) {
      html += '<div class="cat-table">' + cats.map(function (c) {
        var pct = spent > 0 ? Math.round((c.total / spent) * 100) : 0;
        return '<div class="cat-line">' +
          '<span class="cat-name">' + esc(c.category) + '</span>' +
          '<span class="cat-bar"><span style="width:' + pct + '%"></span></span>' +
          '<span class="cat-amt">' + money(c.total) + '</span>' +
          '<span class="cat-pct">' + pct + '%</span>' +
        '</div>';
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
      '</div>' +
      (pending ? '<p class="hint pending-hint">' + pending + ' صنف بانتظار الاعتماد</p>' : '');

    if (!advance.purchases.length) {
      html += '<p class="empty">لم تُسجَّل مشتريات بعد.</p>';
    } else {
      html += '<div class="purchase-list">' + advance.purchases.slice().sort(function (a, b) {
        return String(b.createdAt).localeCompare(String(a.createdAt));
      }).map(function (p) {
        var thumb = p.photo
          ? '<button type="button" class="thumb" data-act="view-photo" data-id="' + p.id + '">' +
              '<img src="' + p.photo + '" alt="فاتورة" /></button>'
          : (closed ? '' :
              '<button type="button" class="thumb thumb-empty" data-act="add-photo" data-id="' + p.id + '" title="إضافة صورة">📷</button>');
        return '<div class="purchase">' +
          thumb +
          '<div class="purchase-main">' +
            '<div class="purchase-name">' + esc(p.name) + '</div>' +
            '<div class="purchase-meta">' + esc(p.category) + ' · ' + dt(p.createdAt) +
              (p.approvalState === 'approved' ? ' · <span class="ap ap-ok">معتمد</span>' :
               p.approvalState === 'rejected' ? ' · <span class="ap ap-no">مرفوض</span>' :
               (closed ? '' : ' · <span class="ap ap-wait">بانتظار الاعتماد</span>')) +
            '</div>' +
          '</div>' +
          '<div class="purchase-side">' +
            '<span class="purchase-price">' + money(p.price) + '</span>' +
            (closed ? '' :
              (!p.approvalState
                ? '<button type="button" class="icon-action ok" data-act="approve-purchase" data-id="' + p.id + '" title="اعتماد">✓</button>' +
                  '<button type="button" class="icon-action del" data-act="reject-purchase" data-id="' + p.id + '" title="رفض">⤫</button>'
                : '') +
              '<button type="button" class="icon-action" data-act="edit-purchase" data-id="' + p.id + '" title="تعديل">✏️</button>' +
              '<button type="button" class="icon-action del" data-act="del-purchase" data-id="' + p.id + '" title="حذف">✕</button>') +
          '</div>' +
        '</div>';
      }).join('') + '</div>';
    }
    html += '</div>';

    html += '<div class="actions">' +
      '<button type="button" class="btn btn-primary full" data-act="share-pdf">📄 مشاركة البيان PDF</button>' +
      '<button type="button" class="btn btn-outline" data-act="print">🖨️ طباعة A5</button>' +
      '<button type="button" class="btn btn-outline" data-act="excel">📥 Excel</button>' +
      '<button type="button" class="btn btn-outline full" data-act="whatsapp">مشاركة نص على واتساب</button>' +
      (closed
        ? '<button type="button" class="btn btn-outline full" data-act="reopen-advance">إعادة فتح العهدة</button>'
        : '<button type="button" class="btn btn-outline" data-act="add-topup">＋ إضافة مبلغ</button>' +
          '<button type="button" class="btn btn-danger-line" data-act="close-advance">قفل العهدة</button>') +
    '</div>';

    if (!closed && !advance.purchases.length) {
      html += '<button type="button" class="btn btn-ghost btn-block" data-act="delete-advance">حذف العهدة الفارغة</button>';
    }

    $('detailBody').innerHTML = html;

    /* A photo is the one heavy thing in the register, so a sync never carries
       it. When a receipt was taken on another device, ask for that one row's
       photo the first time its row is on screen, then keep it locally. */
    if (!closed && window.Sync && Sync.photoFor && !ui.fetchingPhoto) {
      var missing = advance.purchases.filter(function (p) { return !p.photo && p.serverId; });
      if (missing.length) {
        ui.fetchingPhoto = true;
        Promise.all(missing.map(function (p) { return Sync.photoFor(advance, p); }))
          .then(function (got) {
            ui.fetchingPhoto = false;
            if (got.some(function (x) { return !!x; })) renderDetail();
          })
          .catch(function () { ui.fetchingPhoto = false; });
      }
    }
  }

  function categoryOptions(selected) {
    return S.categories().map(function (c) {
      return '<option value="' + esc(c) + '"' + (c === selected ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('') + '<option value="__new">＋ تصنيف جديد…</option>';
  }

  /* ---------- navigation ---------- */

  var VIEWS = ['auth', 'home', 'detail', 'capture', 'approvals', 'reports', 'settings', 'log'];

  function showView(name) {
    ui.view = name;
    VIEWS.forEach(function (v) {
      var el = $('view-' + v);
      if (el) el.classList.toggle('active', v === name);
    });
    var tabFor = name === 'detail' ? 'home' : name;
    var tabs = document.querySelectorAll('#tabbar .tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle('active', tabs[i].getAttribute('data-tab') === tabFor);
    }
    $('tabbar').hidden = (name === 'auth');
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function showHome() { ui.detailId = null; showView('home'); renderHome(); }
  function showDetail(id) { ui.detailId = id; showView('detail'); renderDetail(); }
  function showCapture(advanceId) { ui.captureAdvanceId = advanceId || null; showView('capture'); renderCapture(); }
  function showReports() { showView('reports'); renderReports(); }
  function showApprovals() { showView('approvals'); renderApprovals(); }
  function showSettings() { showView('settings'); renderSettings(); }
  function showLog() { showView('log'); renderLog(); }
  function showAuth() { showView('auth'); renderAuth(); }

  function refresh() {
    if (ui.view === 'detail') renderDetail();
    if (ui.view === 'capture') renderCapture();
    if (ui.view === 'reports') renderReports();
    if (ui.view === 'settings') renderSettings();
    if (ui.view === 'log') renderLog();
    if (ui.view === 'approvals') renderApprovals();
    renderHome();
  }

  /* ---------- screen: تسجيل الدخول ---------- */

  function renderAuth() {
    var msg = $('authMsg');
    if (msg) msg.textContent = '';
  }

  function wireAuth() {
    function busy(on) {
      ['btnSignIn', 'btnSignUp'].forEach(function (id) { var b = $(id); if (b) b.disabled = on; });
    }
    function fail(err) {
      busy(false);
      var msg = $('authMsg');
      if (msg) msg.textContent = (err && err.message) ? err.message : 'تعذر الاتصال';
    }
    $('btnSignIn').addEventListener('click', function () {
      var email = ($('authEmail').value || '').trim();
      var pass = $('authPass').value || '';
      var msg = $('authMsg');
      if (!email || !pass) { if (msg) msg.textContent = 'اكتب البريد وكلمة السر'; return; }
      busy(true);
      if (msg) msg.textContent = 'جارٍ الدخول…';
      Sync.signIn(email, pass).then(function () {
        busy(false);
        toast('تم تسجيل الدخول');
        showHome();
      }).catch(fail);
    });
    $('btnSignUp').addEventListener('click', function () {
      var email = ($('authEmail').value || '').trim();
      var pass = $('authPass').value || '';
      var msg = $('authMsg');
      if (!email || pass.length < 6) { if (msg) msg.textContent = 'اكتب بريداً وكلمة سر من ٦ أحرف على الأقل'; return; }
      busy(true);
      if (msg) msg.textContent = 'جارٍ إنشاء الحساب…';
      Sync.signUp(email, pass).then(function () {
        busy(false);
        toast('تم إنشاء الحساب');
        showHome();
      }).catch(fail);
    });
    $('btnSkipAuth').addEventListener('click', function () {
      ui.skippedAuth = true;
      try { localStorage.setItem('ohda_skip_auth_v1', '1'); } catch (e) { /* private mode */ }
      showHome();
    });
  }

  /* ---------- screen: إضافة مصروف ---------- */

  function renderCapture() {
    var open = S.openAdvances();
    if (!open.length) {
      $('captureBody').innerHTML = '<div class="card"><p class="empty">لا توجد عهدة مفتوحة. افتح عهدة أولاً من الرئيسية.</p>' +
        '<button type="button" class="btn btn-primary btn-block" data-act="go-home">الرئيسية</button></div>';
      return;
    }
    var selected = ui.captureAdvanceId && S.advanceById(ui.captureAdvanceId) ? ui.captureAdvanceId : open[0].id;
    var advance = S.advanceById(selected);

    $('captureBody').innerHTML =
      '<div class="card">' +
        '<div class="card-head"><h2>على أي عهدة؟</h2></div>' +
        '<div class="field"><select id="capAdvance">' + open.map(function (a) {
          return '<option value="' + a.id + '"' + (a.id === selected ? ' selected' : '') + '>عهدة ' + esc(a.no) +
            ' · ' + esc(a.recipient || 'بدون اسم') + ' · متبقي ' + money(S.remaining(a)) + '</option>';
        }).join('') + '</select></div>' +
        '<div class="row-line"><span>المتبقي في هذه العهدة</span><b id="capRemaining">' + money(S.remaining(advance)) + '</b></div>' +
      '</div>' +
      '<div class="card">' +
        '<div class="card-head"><h2>صورة الفاتورة</h2></div>' +
        '<input type="file" id="capPhotoInput" accept="image/*" capture="environment" hidden />' +
        '<div id="capPhotoBox">' +
          '<button type="button" class="photo-drop" id="capPhotoBtn">' +
            '<span class="photo-ico">📷</span>' +
            '<span class="photo-lbl">صوّر الفاتورة</span>' +
            '<span class="photo-hint">اختياري · تُحفظ مع الصنف وتظهر بجانبه في القائمة</span>' +
          '</button>' +
        '</div>' +
      '</div>' +
      '<div class="card">' +
        '<div class="card-head"><h2>المصروف</h2></div>' +
        '<form id="captureForm" autocomplete="off">' +
          '<div class="field"><label for="capAmount">المبلغ</label>' +
            '<input type="text" id="capAmount" inputmode="decimal" placeholder="0" required /></div>' +
          '<div class="field"><label for="capName">اسم الصنف أو البيان</label>' +
            '<input type="text" id="capName" placeholder="مثال: حجاب هاوس المحله" required /></div>' +
          '<div class="field"><label for="capCategory">التصنيف</label>' +
            '<select id="capCategory">' + categoryOptions('أخرى') + '</select></div>' +
          '<button type="submit" class="btn btn-primary btn-block">حفظ وإضافة أخرى</button>' +
          '<button type="button" class="btn btn-outline btn-block" id="capSaveClose" style="margin-top:8px">حفظ والرجوع للعهدة</button>' +
        '</form>' +
      '</div>';

    ui.capturePhoto = null;
    $('capPhotoBtn').addEventListener('click', function () { $('capPhotoInput').click(); });
    $('capPhotoInput').addEventListener('change', function () {
      var file = this.files && this.files[0];
      this.value = '';
      if (!file) return;
      toast('جارٍ تجهيز الصورة…');
      preparePhoto(file).then(function (dataUrl) {
        ui.capturePhoto = dataUrl;
        $('capPhotoBox').innerHTML =
          '<div class="photo-preview"><img src="' + dataUrl + '" alt="فاتورة" />' +
          '<button type="button" class="icon-action del" id="capPhotoClear" title="إزالة">✕</button></div>';
        $('capPhotoClear').onclick = function () {
          ui.capturePhoto = null;
          $('capPhotoBox').innerHTML = '<button type="button" class="photo-drop" id="capPhotoBtn">' +
            '<span class="photo-ico">📷</span><span class="photo-lbl">صوّر الفاتورة</span>' +
            '<span class="photo-hint">اختياري · تُحفظ مع الصنف وتظهر بجانبه في القائمة</span></button>';
          $('capPhotoBtn').onclick = function () { $('capPhotoInput').click(); };
        };
        toast('الصورة جاهزة (' + Math.round(dataUrl.length / 1024) + ' كيلوبايت)');
      }).catch(function () { toast('تعذر قراءة الصورة', true); });
    });

    $('capAdvance').addEventListener('change', function () {
      ui.captureAdvanceId = this.value;
      var a = S.advanceById(this.value);
      var rem = $('capRemaining');
      if (a && rem) rem.textContent = money(S.remaining(a));
    });
    setTimeout(function () {
      var el = $('capAmount');
      if (el) el.focus();
      var close = $('capSaveClose');
      if (close) close.onclick = function () { saveCapture(false); };
    }, 60);
  }

  function saveCapture(andStay) {
    var advanceId = ($('capAdvance') || {}).value || ui.captureAdvanceId;
    var advance = S.advanceById(advanceId);
    if (!advance) { toast('اختر عهدة', true); return; }
    var category = $('capCategory').value;
    if (category === '__new') {
      var name = window.prompt('اسم التصنيف الجديد');
      if (!name) { $('capCategory').value = 'أخرى'; return; }
      var added = S.addCategory(name);
      if (!added.ok) { toast(added.error, true); return; }
      category = added.category;
    }
    var result = S.addPurchase(advance.id, {
      name: $('capName').value,
      price: $('capAmount').value,
      category: category
    });
    if (!result.ok) { toast(result.error, true); return; }
    if (ui.capturePhoto) {
      S.setPurchasePhoto(advance.id, result.purchase.id, ui.capturePhoto);
      ui.capturePhoto = null;
    }
    vibrate();
    toast('تم خصم ' + money(result.purchase.price) + ' من العهدة');
    if (andStay) {
      if (ui.view === 'capture') renderCapture();
      $('capAmount').value = '';
      $('capName').value = '';
      var rem = $('capRemaining');
      if (rem) rem.textContent = money(S.remaining(advance));
      $('capAmount').focus();
      renderHome();
    } else {
      showDetail(advance.id);
    }
  }

  /* ---------- screen: الموافقات ---------- */

  function renderApprovals() {
    var closed = S.closedAdvances();
    var open = S.openAdvances();
    var pending = S.pendingApprovals ? S.pendingApprovals() : [];
    var html = '';

    html += '<div class="card">' +
      '<div class="card-head"><h2>بانتظار الاعتماد</h2><span class="badge' + (pending.length ? '' : ' badge-muted') + '">' +
        pending.length + '</span></div>' +
      (pending.length ? pending.slice(0, 30).map(function (row) {
        var a = row.advance;
        var p = row.purchase;
        return '<div class="ap-row">' +
          '<div class="ap-main">' +
            '<div class="ap-title">' + esc(p.name) + ' · ' + money(p.price) + '</div>' +
            '<div class="ap-meta">عهدة ' + esc(a.no) + ' · ' + esc(p.category) +
              (a.approver ? ' · المعتمد: ' + esc(a.approver) : '') + ' · ' + dt(p.createdAt) + '</div>' +
          '</div>' +
          '<div class="ap-actions">' +
            '<button type="button" class="icon-action ok" data-act="approve-purchase" data-id="' + p.id + '" data-adv="' + a.id + '" title="اعتماد">✓</button>' +
            '<button type="button" class="icon-action del" data-act="reject-purchase" data-id="' + p.id + '" data-adv="' + a.id + '" title="رفض">⤫</button>' +
          '</div>' +
        '</div>';
      }).join('') : '<p class="empty">لا شيء بانتظار الاعتماد. كل المصروفات المسجلة معتمدة أو لا تحتاج مراجعة.</p>') +
      '</div>';

    html += '<div class="card">' +
      '<div class="card-head"><h2>الأدوار</h2></div>' +
      '<p class="hint" style="text-align:right">الحامل هو من يصرف من العهدة، والمعتمد هو من يراجعها قبل القفل. ' +
      'يُكتب كل منهما عند فتح العهدة، ويظهر على البيان المطبوع. الاعتماد والرفض يسجلان الاسم والوقت في سجل التغييرات.</p>' +
      '</div>';

    html += '<div class="card">' +
      '<div class="card-head"><h2>جاهزة للمراجعة</h2><span class="badge badge-muted">' + closed.length + '</span></div>' +
      (closed.length ? closed.slice(0, 5).map(function (a) {
        return '<div class="adv-row">' +
          '<div class="adv-row-main">' +
            '<div class="adv-row-title"><span class="adv-no">رقم ' + esc(a.no) + '</span>' +
              '<span class="adv-who">' + esc(a.recipient || 'بدون اسم') + '</span></div>' +
            '<div class="adv-row-meta">قفلت ' + dt(a.closedAt) + ' · مصروف ' + money(S.spent(a)) + '</div>' +
          '</div>' +
          '<button type="button" class="btn btn-outline btn-sm" data-act="open-detail" data-id="' + a.id + '">عرض</button>' +
        '</div>';
      }).join('') : '<p class="empty">لا توجد عهد مقفولة بعد.</p>') +
      '</div>';

    if (open.length) {
      html += '<div class="card">' +
        '<div class="card-head"><h2>عهد مفتوحة</h2><span class="badge">' + open.length + '</span></div>' +
        open.slice(0, 5).map(function (a) {
          return '<div class="adv-row">' +
            '<div class="adv-row-main">' +
              '<div class="adv-row-title"><span class="adv-no">رقم ' + esc(a.no) + '</span>' +
                '<span class="adv-who">' + esc(a.recipient || 'بدون اسم') + '</span></div>' +
              '<div class="adv-row-meta">متبقي ' + money(S.remaining(a)) + ' من ' + money(a.amount) + '</div>' +
            '</div>' +
            '<button type="button" class="btn btn-outline btn-sm" data-act="open-detail" data-id="' + a.id + '">عرض</button>' +
          '</div>';
        }).join('') +
        '</div>';
    }

    $('approvalsBody').innerHTML = html;
  }

  /* ---------- screen: التقارير ---------- */

  function renderReports() {
    var totals = S.totals();
    var byCategory = {};
    var byMonth = {};
    var byAdvance = [];

    S.DB.advances.forEach(function (a) {
      var spent = S.spent(a);
      if (spent > 0) byAdvance.push({ no: a.no, recipient: a.recipient, spent: spent, amount: a.amount });
      (a.purchases || []).forEach(function (p) {
        var c = p.category || 'أخرى';
        byCategory[c] = (byCategory[c] || 0) + S.num(p.price, 0);
        var d = new Date(p.createdAt);
        if (!isNaN(d.getTime())) {
          var key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
          byMonth[key] = (byMonth[key] || 0) + S.num(p.price, 0);
        }
      });
    });

    var cats = Object.keys(byCategory).map(function (k) { return { k: k, v: byCategory[k] }; })
      .sort(function (a, b) { return b.v - a.v; });
    var maxCat = cats.length ? cats[0].v : 0;

    var months = Object.keys(byMonth).sort().slice(-6);
    var maxMonth = months.reduce(function (m, k) { return Math.max(m, byMonth[k]); }, 0);

    byAdvance.sort(function (a, b) { return b.spent - a.spent; });

    var html = '';
    html += '<div class="card">' +
      '<div class="card-head"><h2>الإجمالي</h2></div>' +
      '<div class="stat-strip">' +
        '<div class="stat"><span class="stat-num">' + totals.purchases + '</span><span class="stat-lbl">صنف مسجل</span></div>' +
        '<div class="stat"><span class="stat-num">' + money(totals.openSpent) + '</span><span class="stat-lbl">مصروف العهد المفتوحة</span></div>' +
        '<div class="stat"><span class="stat-num' + (totals.openRemaining < 0 ? ' neg' : '') + '">' + money(totals.openRemaining) + '</span><span class="stat-lbl">المتبقي</span></div>' +
      '</div>' +
      '<div class="row-line"><span>عهد مفتوحة</span><b>' + totals.openCount + '</b></div>' +
      '<div class="row-line"><span>عهد مقفولة</span><b>' + totals.closedCount + '</b></div>' +
      '<div class="row-line"><span>إجمالي المبالغ المفتوحة</span><b>' + money(totals.openAmount) + '</b></div>' +
      '</div>';

    html += '<div class="card">' +
      '<div class="card-head"><h2>المصروف حسب التصنيف</h2></div>' +
      (cats.length ? cats.map(function (c) {
        var w = maxCat ? Math.round((c.v / maxCat) * 100) : 0;
        return '<div class="bar-row"><span class="bar-lbl">' + esc(c.k) + '</span>' +
          '<span class="bar"><span style="width:' + w + '%"></span></span>' +
          '<span class="bar-val">' + money(c.v) + '</span></div>';
      }).join('') : '<p class="empty">لا توجد مصروفات بعد.</p>') +
      '</div>';

    html += '<div class="card">' +
      '<div class="card-head"><h2>المصروف حسب الشهر</h2></div>' +
      (months.length ? months.map(function (k) {
        var w = maxMonth ? Math.round((byMonth[k] / maxMonth) * 100) : 0;
        return '<div class="bar-row"><span class="bar-lbl">' + k + '</span>' +
          '<span class="bar"><span style="width:' + w + '%"></span></span>' +
          '<span class="bar-val">' + money(byMonth[k]) + '</span></div>';
      }).join('') : '<p class="empty">لا توجد مصروفات بعد.</p>') +
      '</div>';

    html += '<div class="card">' +
      '<div class="card-head"><h2>التصنيف داخل كل عهدة</h2></div>' +
      (S.DB.advances.filter(function (a) { return (a.purchases || []).length; }).length
        ? S.DB.advances.filter(function (a) { return (a.purchases || []).length; })
            .sort(function (a, b) { return String(b.openedAt).localeCompare(String(a.openedAt)); })
            .slice(0, 8).map(function (a) {
              var total = S.spent(a);
              var cats = S.categoryTotals(a);
              return '<div class="cat-adv">' +
                '<div class="cat-adv-head"><b>عهدة ' + esc(a.no) + '</b>' +
                  '<span>' + money(total) + '</span></div>' +
                cats.map(function (c) {
                  var pct = total > 0 ? Math.round((c.total / total) * 100) : 0;
                  return '<div class="cat-line">' +
                    '<span class="cat-name">' + esc(c.category) + '</span>' +
                    '<span class="cat-bar"><span style="width:' + pct + '%"></span></span>' +
                    '<span class="cat-amt">' + money(c.total) + '</span>' +
                    '<span class="cat-pct">' + pct + '%</span>' +
                  '</div>';
                }).join('') +
              '</div>';
            }).join('')
        : '<p class="empty">لا توجد مصروفات بعد.</p>') +
      '</div>';

    html += '<div class="card">' +
      '<div class="card-head"><h2>أعلى العهد صرفاً</h2></div>' +
      (byAdvance.length ? byAdvance.slice(0, 5).map(function (a) {
        return '<div class="adv-row"><div class="adv-row-main">' +
          '<div class="adv-row-title"><span class="adv-no">رقم ' + esc(a.no) + '</span>' +
            '<span class="adv-who">' + esc(a.recipient || 'بدون اسم') + '</span></div>' +
          '<div class="adv-row-meta">مصروف ' + money(a.spent) + ' من ' + money(a.amount) + '</div>' +
          '</div></div>';
      }).join('') : '<p class="empty">لا توجد مصروفات بعد.</p>') +
      '</div>';

    $('reportsBody').innerHTML = html;
  }

  /* ---------- screen: الإعدادات ---------- */

  function renderSettings() {
    var s = S.DB.settings;
    var session = window.Sync ? Sync.session() : null;
    var html = '';

    html += '<div class="card">' +
      '<div class="card-head"><h2>الحساب والمزامنة</h2></div>' +
      (session
        ? '<div class="row-line"><span>مسجل باسم</span><b dir="ltr">' + esc(session.email || '') + '</b></div>' +
          '<div class="row-line"><span>الحالة</span><b>' + esc(Sync.statusText()) + '</b></div>' +
          '<div class="row-line"><span>آخر مزامنة</span><b>' + esc(fmtWhen(Sync.lastSyncAt()) || 'لم تتم بعد') + '</b></div>' +
          '<button type="button" class="btn btn-primary btn-block" id="setSyncNow" style="margin-top:8px">مزامنة الآن</button>' +
          '<button type="button" class="btn btn-outline btn-block" id="setSignOut" style="margin-top:8px">تسجيل الخروج</button>'
        : '<p class="hint" style="text-align:right">التطبيق يعمل بدون حساب. سجّل الدخول لتظهر نفس العهد على جهاز آخر.</p>' +
          '<button type="button" class="btn btn-primary btn-block" id="setSignIn">تسجيل الدخول</button>') +
      '<p class="hint" id="setSyncMsg" style="text-align:center;min-height:16px"></p>' +
      '</div>';

    html += '<div class="card">' +
      '<div class="card-head"><h2>بيانات المحضر</h2></div>' +
      '<div class="field"><label for="setCompany">اسم الشركة أو المكتب (يظهر أعلى المحضر)</label>' +
        '<input type="text" id="setCompany" value="' + esc(s.companyName) + '" /></div>' +
      '<div class="field"><label for="setFooter">ملاحظة أسفل المحضر (اختياري)</label>' +
        '<input type="text" id="setFooter" value="' + esc(s.footerNote) + '" /></div>' +
      '<button type="button" class="btn btn-primary btn-block" id="saveSettings">حفظ</button>' +
      '</div>';

    html += '<div class="card">' +
      '<div class="card-head"><h2>البيانات</h2></div>' +
      '<button type="button" class="btn btn-outline btn-block" data-act="import-excel" style="margin-bottom:8px">استيراد عهد من التطبيق القديم (Excel)</button>' +
      '<div class="grid-2">' +
        '<button type="button" class="btn btn-outline" data-act="export-json">تصدير نسخة JSON</button>' +
        '<button type="button" class="btn btn-outline" data-act="import-json">استعادة نسخة JSON</button>' +
      '</div>' +
      '<button type="button" class="btn btn-outline btn-block" id="setOpenLog" style="margin-top:8px">سجل التغييرات</button>' +
      '</div>';

    var v = window.OHDA_VERSION || {};
    html += '<p class="hint" style="text-align:center">عهدة ' + esc(v.name || '') +
      (v.code ? ' (' + esc(v.code) + ')' : '') + (v.builtAt ? ' · بُني ' + esc(v.builtAt) : '') + '</p>';

    $('settingsBody').innerHTML = html;

    setTimeout(function () {
      var btn = $('saveSettings');
      if (btn) btn.onclick = function () {
        var result = S.saveSettings({ companyName: $('setCompany').value, footerNote: $('setFooter').value });
        if (!result.ok) { toast('تعذر الحفظ', true); return; }
        toast('تم حفظ الإعدادات');
        renderHome();
      };
      var si = $('setSignIn');
      if (si) si.onclick = showAuth;
      var sn = $('setSyncNow');
      if (sn) sn.onclick = function () {
        sn.disabled = true;
        var msg = $('setSyncMsg');
        if (msg) msg.textContent = 'جارٍ المزامنة…';
        Sync.syncNow().then(function () { sn.disabled = false; renderSettings(); });
      };
      var so = $('setSignOut');
      if (so) so.onclick = function () {
        Sync.signOut();
        toast('تم تسجيل الخروج');
        renderSettings();
      };
      var lg = $('setOpenLog');
      if (lg) lg.onclick = showLog;
    }, 30);
  }

  function fmtWhen(isoStr) {
    if (!isoStr) return '';
    var d = new Date(isoStr);
    if (isNaN(d.getTime())) return '';
    var p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + '  ' + p(d.getDate()) + '/' + (d.getMonth() + 1);
  }

  /* ---------- screen: سجل التغييرات ---------- */

  function renderLog() {
    var entries = S.logEntries ? S.logEntries() : [];
    var html = '<div class="card">' +
      '<div class="card-head"><h2>آخر التغييرات</h2><span class="badge badge-muted">' + entries.length + '</span></div>' +
      (entries.length ? entries.map(function (e) {
        return '<div class="log-row">' +
          '<span class="log-act ' + (e.action === 'حذف' ? 'del' : '') + '">' + esc(e.action) + '</span>' +
          '<span class="log-main">' + esc(e.label) + '</span>' +
          '<span class="log-time">' + esc(dt(e.at)) + '</span>' +
        '</div>';
      }).join('') : '<p class="empty">لا توجد تغييرات مسجلة بعد.</p>') +
      '</div>';
    $('logBody').innerHTML = html;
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
          '<div class="grid-2">' +
            '<div class="field">' +
              '<label for="newHolder">الحامل (من يصرف)</label>' +
              '<input type="text" id="newHolder" placeholder="اسم أو بريد" />' +
            '</div>' +
            '<div class="field">' +
              '<label for="newApprover">المعتمد (من يراجع)</label>' +
              '<input type="text" id="newApprover" placeholder="اسم أو بريد" />' +
            '</div>' +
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
      project: $('newProject').value,
      holder: ($('newHolder') || {}).value || '',
      approver: ($('newApprover') || {}).value || ''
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

  function approvalFlow(purchaseId, advanceId, state) {
    var adv = S.advanceById(advanceId || ui.detailId);
    if (!adv) return;
    var p = adv.purchases.filter(function (x) { return x.id === purchaseId; })[0];
    if (!p) return;
    var session = window.Sync ? Sync.session() : null;
    var who = session && session.email ? session.email : 'بدون حساب';

    if (state === 'rejected') {
      var note = window.prompt('سبب الرفض (اختياري)', '');
      if (note === null) return;
      var r = S.setApproval(adv.id, purchaseId, 'rejected', who, note);
      if (!r.ok) { toast(r.error, true); return; }
      toast('رُفض "' + p.name + '"');
    } else {
      var res = S.setApproval(adv.id, purchaseId, 'approved', who, '');
      if (!res.ok) { toast(res.error, true); return; }
      toast('اعتُمد "' + p.name + '"');
    }
    refresh();
  }

  function addTopupSheet() {
    var advance = S.advanceById(ui.detailId);
    if (!advance) return;
    openSheet(
      sheetHead('إضافة مبلغ للعهدة') +
      '<div class="sheet-card">' +
        '<p class="hint" style="text-align:right">يُضاف المبلغ إلى نفس العهدة بدل فتح عهدة جديدة. ' +
        'المتاح الآن ' + money(S.remaining(advance)) + ' من ' + money(S.advanceTotal(advance)) + '.</p>' +
        '<form id="topupForm" autocomplete="off">' +
          '<div class="field"><label for="topAmount">المبلغ المضاف</label>' +
            '<input type="text" id="topAmount" inputmode="decimal" placeholder="0" required /></div>' +
          '<div class="field"><label for="topNote">ملاحظة (اختياري)</label>' +
            '<input type="text" id="topNote" placeholder="مثال: دفعة إضافية من الخزنة" /></div>' +
          '<button type="submit" class="btn btn-primary btn-block">إضافة</button>' +
        '</form>' +
      '</div>'
    );
    setTimeout(function () { var el = $('topAmount'); if (el) el.focus(); }, 60);
  }

  function submitTopup(form) {
    var advance = S.advanceById(ui.detailId);
    if (!advance) return;
    var result = S.addTopup(advance.id, { amount: $('topAmount').value, note: $('topNote').value });
    if (!result.ok) { toast(result.error, true); return; }
    closeSheet();
    vibrate();
    renderDetail();
    renderHome();
    toast('تمت إضافة ' + money(result.topup.amount) + ' إلى العهدة');
  }

  function reopenFlow() {
    var advance = S.advanceById(ui.detailId);
    if (!advance) return;
    confirmDialog('إعادة فتح العهدة', 'ستعود العهدة رقم ' + advance.no + ' قابلة للتعديل، ويُلغى وقت القفل. سجل التغييرات يحفظ ما حدث.', 'إعادة الفتح', false, function () {
      var result = S.reopenAdvance(advance.id);
      if (!result.ok) { toast(result.error, true); return; }
      renderDetail();
      renderHome();
      toast('أُعيد فتح العهدة');
    });
  }

  function addPhotoFlow(purchaseId) {
    ui.photoTargetId = purchaseId;
    var input = $('purPhotoInput');
    if (input) input.click();
  }

  function closeAdvanceFlow() {
    var advanceNow = S.advanceById(ui.detailId);
    var pend = advanceNow ? advanceNow.purchases.filter(function (p) { return !p.approvalState; }).length : 0;
    var advance = S.advanceById(ui.detailId);
    if (!advance) return;
    var remaining = S.remaining(advance);
    confirmDialog(
      'قفل العهدة',
      'سيتم قفل عهدة رقم ' + advance.no + ' ومنع أي تعديل عليها. المصروف ' + money(S.spent(advance)) +
        ' والمتبقي ' + money(remaining) + '.' +
        (pend ? ' ما زال ' + pend + ' صنف بانتظار الاعتماد، ويمكن اعتماده بعد القفل من شاشة الموافقات.' : ''),
      'قفل العهدة',
      false,
      function () {
        var session = window.Sync ? Sync.session() : null;
      var result = S.closeAdvance(advance.id, session && session.email ? session.email : 'بدون حساب');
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
        '<td class="c-price">' + money(p.price) +
          (p.approvalState === 'rejected' ? ' <span style="color:#b4453f">(مرفوض)</span>' : '') + '</td>' +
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
          '<td>المستلم: ' + esc(advance.recipient || '—') +
            (advance.holder ? ' — الحامل: ' + esc(advance.holder) : '') +
            (advance.approver ? ' — المعتمد: ' + esc(advance.approver) : '') + '</td>' +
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
        ((advance.topups || []).length ? '<tr><td class="lbl">مبالغ مضافة (' + advance.topups.length + ')</td><td class="val">' +
          money(S.topupTotal(advance)) + '</td></tr>' : '') +
        '<tr><td class="lbl">إجمالي المنصرف (' + advance.purchases.length + ' صنف)</td><td class="val">' + money(spent) + '</td></tr>' +
        '<tr class="strong"><td class="lbl">المتبقي من العهدة</td><td class="val">' + money(remaining) + '</td></tr>' +
      '</tbody></table>' +
      (cats ? '<div class="dist">توزيع المصروفات: ' + cats + '</div>' : '') +
      '<div class="sign">' +
        '<div><div class="line"></div>توقيع مستلم العهدة</div>' +
        '<div><div class="line"></div>توقيع المراجع / الاعتماد</div>' +
      '</div>' +
      (advance.closedAt && advance.closedBy ? '<div class="dist">قفلها: ' + esc(advance.closedBy) + ' في ' + dt(advance.closedAt) + '</div>' : '') +
      '<div class="stamp">' + printedAt + '</div>' +
      footerNote +
      '</body></html>';
  }

  /* One tap produces a PDF file and opens the phone's share sheet, so the
     statement goes straight into WhatsApp instead of through a printer. */
  async function shareStatement() {
    var advance = S.advanceById(ui.detailId);
    if (!advance) return;
    if (!window.Statement) { toast('تجهيز الملف غير متاح', true); return; }

    toast('جارٍ تجهيز البيان…');
    try {
      var blob = await Statement.build(advance, buildReceiptHtml(advance));
      var ok = await saveFile(blob, 'عهدة-' + String(advance.no).replace(/[^\w\u0600-\u06FF-]/g, '') + '.pdf');
      if (ok) toast('البيان جاهز للمشاركة');
    } catch (err) {
      toast('تعذر تجهيز الملف، جرّب الطباعة', true);
    }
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
      ['مبالغ مضافة', S.topupTotal(advance)],
      ['إجمالي العهدة', S.advanceTotal(advance)],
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
    lines.push('المبلغ: ' + money(S.advanceTotal(advance)) +
      (S.topupTotal(advance) > 0 ? ' (الأساسي ' + money(advance.amount) + ' + مضاف ' + money(S.topupTotal(advance)) + ')' : ''));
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
      case 'go-home': showHome(); break;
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
      case 'reopen-advance': reopenFlow(); break;
      case 'add-topup': addTopupSheet(); break;
      case 'approve-purchase': approvalFlow(id, target.getAttribute('data-adv'), 'approved'); break;
      case 'reject-purchase': approvalFlow(id, target.getAttribute('data-adv'), 'rejected'); break;
      case 'add-photo': addPhotoFlow(id); break;
      case 'view-photo': {
        var advP = S.advanceById(ui.detailId);
        var purP = advP && advP.purchases.filter(function (x) { return x.id === id; })[0];
        if (purP && purP.photo) openPhotoViewer(purP.photo, purP.name);
        break;
      }
      case 'delete-advance': deleteAdvanceFlow(); break;
      case 'save-capture-close': saveCapture(false); break;
      case 'share-pdf': shareStatement(); break;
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
    } else if (form.id === 'topupForm') {
      event.preventDefault();
      submitTopup(form);
    } else if (form.id === 'captureForm') {
      event.preventDefault();
      saveCapture(true);
    } else if (form.id === 'editPurchaseForm') {
      event.preventDefault();
      submitEditPurchase(form);
    }
  });

  document.addEventListener('DOMContentLoaded', function () {
    $('btnOpenAdvance').addEventListener('click', openNewAdvanceSheet);
    $('btnBack').addEventListener('click', showHome);
    $('btnCaptureBack').addEventListener('click', function () {
      if (ui.detailId && S.advanceById(ui.detailId)) showDetail(ui.detailId); else showHome();
    });
    $('btnLogBack').addEventListener('click', showSettings);

    $('advSearch').addEventListener('input', function () {
      ui.query = this.value;
      renderHome();
    });

    var filterBtns = document.querySelectorAll('#advFilter .chip-btn');
    for (var fi = 0; fi < filterBtns.length; fi++) {
      filterBtns[fi].addEventListener('click', function () {
        ui.filter = this.getAttribute('data-filter');
        for (var k = 0; k < filterBtns.length; k++) filterBtns[k].classList.toggle('active', filterBtns[k] === this);
        renderHome();
      });
    }

    var tabs = document.querySelectorAll('#tabbar .tab');
    for (var ti = 0; ti < tabs.length; ti++) {
      tabs[ti].addEventListener('click', function () {
        var target = this.getAttribute('data-tab');
        if (target === 'home') showHome();
        else if (target === 'capture') showCapture(ui.detailId);
        else if (target === 'reports') showReports();
        else if (target === 'approvals') showApprovals();
        else if (target === 'settings') showSettings();
      });
    }

    $('syncPill').addEventListener('click', showSettings);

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

    var purPhoto = $('purPhotoInput');
    if (purPhoto) {
      purPhoto.addEventListener('change', function () {
        var file = this.files && this.files[0];
        this.value = '';
        var targetId = ui.photoTargetId;
        ui.photoTargetId = null;
        if (!file || !targetId) return;
        toast('جارٍ تجهيز الصورة…');
        preparePhoto(file).then(function (dataUrl) {
          var result = S.setPurchasePhoto(ui.detailId, targetId, dataUrl);
          if (!result.ok) { toast(result.error, true); return; }
          renderDetail();
          toast('أُضيفت الصورة (' + Math.round(dataUrl.length / 1024) + ' كيلوبايت)');
        }).catch(function () { toast('تعذر قراءة الصورة', true); });
      });
    }

    document.addEventListener('ohda-synced', function () { refresh(); });

    S.load();
    if (window.Sync) Sync.init();
    wireAuth();

    var skipped = false;
    try { skipped = localStorage.getItem('ohda_skip_auth_v1') === '1'; } catch (e) { skipped = false; }
    ui.skippedAuth = skipped;

    if (Sync.session() || skipped) showHome(); else showAuth();

    /* No service worker: inside the app the assets are local files already, and
       a cache-first worker kept serving the previous build after an update. */
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then(function (list) {
        list.forEach(function (r) { r.unregister(); });
      }).catch(function () {});
      if (window.caches && caches.keys) {
        caches.keys().then(function (keys) {
          keys.forEach(function (k) { if (k.indexOf('ohda-cache') === 0) caches.delete(k); });
        }).catch(function () {});
      }
    }
  });
})();
