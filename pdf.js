/* ==========================================================================
   pdf.js — بيان العهدة كملف PDF
   --------------------------------------------------------------------------
   The statement is the thing a holder actually hands over, so it has to leave
   the app as a file: one tap, straight into WhatsApp, no printer in the middle.

   The layout is the same HTML the A5 print uses. It is laid out off-screen at
   A4 width, drawn onto a canvas at twice the resolution, and wrapped in a PDF.
   Drawing it through the browser's own renderer is deliberate: Arabic needs
   real shaping and bidi ordering, which a PDF text library does not do on its
   own, and a canvas gets it exactly right.

   No dependency: the PDF writer below is small enough to keep in the app.
   ========================================================================== */
(function (global) {
  'use strict';

  var A4_WIDTH_PX = 794;      /* 210mm at 96dpi */
  var A4_HEIGHT_PX = 1123;
  var SCALE = 2;              /* draw at 2x for a sharp print */

  function extract(html) {
    var style = '';
    var body = html;
    var m = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    if (m) style = m[1];
    var b = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
    if (b) body = b[1];
    return { style: style, body: body };
  }

  function stage(parts, height) {
    var el = document.getElementById('pdfStage');
    if (!el) {
      el = document.createElement('div');
      el.id = 'pdfStage';
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText = 'position:fixed;top:0;right:-20000px;width:' + A4_WIDTH_PX +
        'px;background:#fff;direction:rtl;z-index:-1;';
      document.body.appendChild(el);
    }
    el.style.height = height ? (height + 'px') : 'auto';
    el.innerHTML = '<style>' + parts.style + '</style>' +
      '<div class="pdf-page" style="width:' + A4_WIDTH_PX + 'px;background:#fff;padding:0">' +
      parts.body + '</div>';
    return el;
  }

  function measure(parts) {
    var el = stage(parts, null);
    var h = el.scrollHeight || A4_HEIGHT_PX;
    return Math.max(A4_HEIGHT_PX, Math.ceil(h));
  }

  function rasterize(parts, height) {
    return new Promise(function (resolve, reject) {
      var el = stage(parts, height);
      var html = el.innerHTML;
      var svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="' + A4_WIDTH_PX + '" height="' + height + '">' +
        '<foreignObject x="0" y="0" width="100%" height="100%">' +
        '<div xmlns="http://www.w3.org/1999/xhtml" dir="rtl" style="width:' + A4_WIDTH_PX +
        'px;background:#ffffff;font-family:Tahoma,Arial,sans-serif">' + html + '</div>' +
        '</foreignObject></svg>';

      var url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      var img = new Image();
      img.onload = function () {
        try {
          var canvas = document.createElement('canvas');
          canvas.width = A4_WIDTH_PX * SCALE;
          canvas.height = height * SCALE;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve({ dataUrl: canvas.toDataURL('image/jpeg', 0.9), width: canvas.width, height: canvas.height });
        } catch (e) { reject(e); }
      };
      img.onerror = function () { reject(new Error('تعذر تجهيز البيان')); };
      img.src = url;
    });
  }

  /* ---------- a very small PDF writer ---------- */

  function latin1Bytes(str) {
    var out = new Uint8Array(str.length);
    for (var i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }

  function jpegToPdf(jpegDataUrl, pxWidth, pxHeight) {
    var base64 = jpegDataUrl.split(',')[1];
    var raw = atob(base64);
    var img = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) img[i] = raw.charCodeAt(i);

    /* A4 portrait in points */
    var wPt = 595.28;
    var hPt = wPt * (pxHeight / pxWidth);

    var head = '%PDF-1.4\n';
    var objects = [];
    objects.push('<< /Type /Catalog /Pages 2 0 R >>');
    objects.push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + wPt.toFixed(2) + ' ' + hPt.toFixed(2) +
      '] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>');
    objects.push('<< /Type /XObject /Subtype /Image /Width ' + pxWidth + ' /Height ' + pxHeight +
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + img.length + ' >>');
    var stream = 'q\n' + wPt.toFixed(2) + ' 0 0 ' + hPt.toFixed(2) + ' 0 0 cm\n/Im0 Do\nQ\n';
    objects.push('<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream');

    var chunks = [latin1Bytes(head)];
    var offsets = [];
    var pos = chunks[0].length;

    for (var n = 0; n < objects.length; n++) {
      var num = n + 1;
      var prefix = latin1Bytes(num + ' 0 obj\n');
      var body = latin1Bytes(objects[num - 1] + '\n');
      var suffix = latin1Bytes('endobj\n');
      offsets.push(pos);
      if (num === 4) {
        /* an image XObject is still a stream: dictionary, stream, bytes, endstream */
        var streamHead = latin1Bytes('stream\n');
        var streamTail = latin1Bytes('\nendstream\n');
        chunks.push(prefix, body, streamHead, img, streamTail, suffix);
        pos += prefix.length + body.length + streamHead.length + img.length + streamTail.length + suffix.length;
      } else {
        chunks.push(prefix, body, suffix);
        pos += prefix.length + body.length + suffix.length;
      }
    }

    var xrefPos = pos;
    var xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
    offsets.forEach(function (off) {
      xref += String(off).padStart(10, '0') + ' 00000 n \n';
    });
    xref += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF\n';
    chunks.push(latin1Bytes(xref));

    var total = chunks.reduce(function (s, c) { return s + c.length; }, 0);
    var out = new Uint8Array(total);
    var at = 0;
    chunks.forEach(function (c) { out.set(c, at); at += c.length; });
    return out;
  }

  function build(advance, html) {
    var parts = extract(html);
    return new Promise(function (resolve, reject) {
      try {
        var height = measure(parts);
        rasterize(parts, height).then(function (img) {
          var bytes = jpegToPdf(img.dataUrl, img.width, img.height);
          var el = document.getElementById('pdfStage');
          if (el) el.remove();
          resolve(new Blob([bytes], { type: 'application/pdf' }));
        }).catch(reject);
      } catch (e) { reject(e); }
    });
  }

  global.Statement = { build: build };
})(window);
