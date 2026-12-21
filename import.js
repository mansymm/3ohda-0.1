/* ==========================================================================
   import.js — reads the old app's Excel export ("كل العهد.xlsx")
   Works in the browser (window.OhdaImport) and in node (module.exports),
   so the exact same parser is used for the in-app preview and for testing.
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OhdaImport = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- text helpers ---------- */

  var AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
  var FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

  function latinDigits(value) {
    return String(value == null ? '' : value).replace(/[٠-٩۰-۹]/g, function (ch) {
      var i = AR_DIGITS.indexOf(ch);
      if (i >= 0) return String(i);
      i = FA_DIGITS.indexOf(ch);
      return i >= 0 ? String(i) : ch;
    });
  }

  function clean(value) {
    return String(value == null ? '' : value)
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** Money out of a cell that may be a number, "1,000", "١٠٠٠" or a string. */
  function parseMoney(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number') return isFinite(value) ? value : null;
    var text = latinDigits(String(value)).replace(/[,\u066c\s]/g, '');
    var match = text.match(/-?\d+(\.\d+)?/);
    return match ? Number(match[0]) : null;
  }

  /** "2026/11/19 23:04" (local wall clock) -> ISO string. Null when unreadable. */
  function parseDateTime(value) {
    if (value === null || value === undefined || value === '') return null;
    if (value instanceof Date && !isNaN(value.getTime())) return value.toISOString();

    // Excel serial date
    if (typeof value === 'number' && value > 20000 && value < 80000) {
      var ms = Math.round((value - 25569) * 86400 * 1000);
      return new Date(ms).toISOString();
    }

    var text = latinDigits(String(value)).trim();
    if (!text) return null;
    if (/لم\s*تُ?قفل|لم\s*تقفل|—|-{2,}/.test(text)) return null;

    var m = text.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m) {
      var d = new Date(text);
      return isNaN(d.getTime()) ? null : d.toISOString();
    }
    var date = new Date(
      Number(m[1]), Number(m[2]) - 1, Number(m[3]),
      Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0)
    );
    return isNaN(date.getTime()) ? null : date.toISOString();
  }

  /** "عهدة ٥" -> "5"; "عهدة 12" -> "12"; anything else -> '' */
  function advanceNumberFromSheetName(name) {
    var text = latinDigits(String(name || ''));
    var m = text.match(/(\d+)/);
    return m ? String(Number(m[1])) : '';
  }

  /* ---------- grid helpers ---------- */

  function findLabel(rows, labels) {
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r] || [];
      for (var c = 0; c < row.length; c++) {
        var cell = clean(row[c]);
        if (!cell) continue;
        for (var i = 0; i < labels.length; i++) {
          if (cell === labels[i]) return { row: r, col: c };
        }
      }
    }
    return null;
  }

  function valueRightOf(rows, pos) {
    if (!pos) return null;
    var row = rows[pos.row] || [];
    return row[pos.col + 1];
  }

  function isBlankRow(row) {
    return !(row || []).some(function (cell) { return clean(cell) !== ''; });
  }

  /* ---------- one sheet ---------- */

  function parseSheet(sheetName, rows) {
    var result = {
      sheet: sheetName,
      no: advanceNumberFromSheetName(sheetName),
      recipient: '',
      project: '',
      amount: null,
      openedAt: null,
      closedAt: null,
      purchases: [],
      sheetSpent: null,
      sheetRemaining: null,
      warnings: []
    };

    var headerPos = findLabel(rows, ['الصنف']);
    var hasPurchaseTable = !!headerPos;

    result.no = clean(valueRightOf(rows, findLabel(rows, ['رقم العهدة']))) || result.no;
    result.no = latinDigits(result.no).replace(/[^\d]/g, '') || result.no;

    result.recipient = clean(valueRightOf(rows, findLabel(rows, ['المستلم'])));
    result.project = clean(valueRightOf(rows, findLabel(rows, ['المشروع'])));

    var amount = parseMoney(valueRightOf(rows, findLabel(rows, ['المبلغ الأساسي'])));
    if (amount === null) amount = parseMoney(valueRightOf(rows, findLabel(rows, ['إجمالي العهدة'])));
    result.amount = amount;

    result.openedAt = parseDateTime(valueRightOf(rows, findLabel(rows, ['وقت فتح العهدة'])));
    result.closedAt = parseDateTime(valueRightOf(rows, findLabel(rows, ['وقت قفل العهدة'])));

    var spentPos = findLabel(rows, ['إجمالي المصروف']);
    if (spentPos) result.sheetSpent = parseMoney(valueRightOf(rows, spentPos));
    var remainingPos = findLabel(rows, ['المتبقي']);
    if (remainingPos) result.sheetRemaining = parseMoney(valueRightOf(rows, remainingPos));

    if (hasPurchaseTable) {
      var headerRow = rows[headerPos.row] || [];
      var colName = headerPos.col;
      var colCategory = -1;
      var colPrice = -1;
      var colTime = -1;
      for (var c = 0; c < headerRow.length; c++) {
        var head = clean(headerRow[c]);
        if (head === 'التصنيف') colCategory = c;
        else if (head === 'السعر') colPrice = c;
        else if (head === 'وقت التسجيل') colTime = c;
      }
      if (colPrice < 0) result.warnings.push('عمود السعر غير موجود');

      for (var r = headerPos.row + 1; r < rows.length; r++) {
        var row = rows[r] || [];
        if (isBlankRow(row)) break;
        var first = clean(row[colName]);
        if (/^إجمالي/.test(first)) break;

        var name = clean(row[colName]);
        if (!name) continue;
        var price = parseMoney(row[colPrice]);
        if (price === null || price <= 0) {
          result.warnings.push('سطر بسعر غير صالح تم تجاهله: ' + name);
          continue;
        }
        result.purchases.push({
          name: name,
          price: price,
          category: clean(row[colCategory]) || 'أخرى',
          createdAt: parseDateTime(row[colTime]) || result.openedAt || null
        });
      }
    } else {
      result.warnings.push('لا يوجد جدول مشتريات في الشيت');
    }

    if (!result.openedAt) result.warnings.push('تاريخ فتح العهدة غير موجود');
    if (result.amount === null || result.amount <= 0) result.warnings.push('مبلغ العهدة غير موجود');
    if (!result.no) result.warnings.push('رقم العهدة غير موجود');

    result.valid = !!result.no && result.amount > 0 && !!result.openedAt;
    return result;
  }

  /* ---------- whole workbook ---------- */

  function readType(data) {
    if (typeof data === 'string') return 'binary';
    if (typeof Buffer !== 'undefined' && typeof Buffer.isBuffer === 'function' && Buffer.isBuffer(data)) return 'buffer';
    if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) return 'array';
    return 'array';
  }

  function parseWorkbook(XLSX, data) {
    var payload = data;
    if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) payload = new Uint8Array(data);
    var wb = XLSX.read(payload, { type: readType(data) });
    var advances = [];
    var warnings = [];

    wb.SheetNames.forEach(function (name) {
      var rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' });
      var parsed = parseSheet(name, rows);
      if (!parsed.valid) {
        warnings.push('تم تجاهل الشيت "' + name + '": ' + (parsed.warnings.join('، ') || 'بيانات ناقصة'));
        return;
      }
      parsed.warnings.forEach(function (w) { warnings.push(name + ': ' + w); });
      advances.push(parsed);
    });

    advances.sort(function (a, b) { return Number(a.no) - Number(b.no); });
    return { advances: advances, warnings: warnings };
  }

  /* ---------- import plan (preview) ---------- */

  function sameAdvance(existing, candidate) {
    if (String(existing.no) !== String(candidate.no)) return false;
    if (!existing.openedAt || !candidate.openedAt) return false;
    // match to the minute: the old app stored "YYYY/MM/DD HH:MM"
    var a = new Date(existing.openedAt);
    var b = new Date(candidate.openedAt);
    if (isNaN(a.getTime()) || isNaN(b.getTime())) return false;
    return Math.abs(a.getTime() - b.getTime()) < 60000;
  }

  function spentOf(advance) {
    return (advance.purchases || []).reduce(function (s, p) { return s + Number(p.price || 0); }, 0);
  }

  /**
   * Decide what would happen on import, without writing anything.
   * existing: the advances already in the app.
   */
  function planImport(parsed, existing) {
    var existingList = existing || [];
    var seen = [];
    var items = [];
    var totals = { newAdvances: 0, skipped: 0, purchases: 0, spent: 0, mismatches: 0 };

    parsed.advances.forEach(function (advance) {
      var spent = spentOf(advance);
      var remaining = Number(advance.amount || 0) - spent;
      var alreadyInApp = existingList.some(function (e) { return sameAdvance(e, advance); });
      var duplicateInFile = seen.some(function (e) { return sameAdvance(e, advance); });
      seen.push(advance);

      var status = alreadyInApp ? 'exists' : (duplicateInFile ? 'duplicate' : 'new');
      var mismatch = advance.sheetSpent !== null && Math.abs(advance.sheetSpent - spent) > 0.009;

      if (status === 'new') {
        totals.newAdvances += 1;
        totals.purchases += advance.purchases.length;
        totals.spent += spent;
      } else {
        totals.skipped += 1;
      }
      if (mismatch) totals.mismatches += 1;

      items.push({
        advance: advance,
        status: status,
        spent: spent,
        remaining: remaining,
        mismatch: mismatch,
        sheetSpent: advance.sheetSpent,
        sheetRemaining: advance.sheetRemaining
      });
    });

    return { items: items, totals: totals };
  }

  return {
    parseWorkbook: parseWorkbook,
    parseSheet: parseSheet,
    planImport: planImport,
    parseMoney: parseMoney,
    parseDateTime: parseDateTime,
    advanceNumberFromSheetName: advanceNumberFromSheetName,
    latinDigits: latinDigits,
    spentOf: spentOf,
    sameAdvance: sameAdvance
  };
});
