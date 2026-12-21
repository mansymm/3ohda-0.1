const puppeteer = require('puppeteer');
(async () => {
  const browser = await puppeteer.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 430, height: 940, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  await page.goto('http://127.0.0.1:8899/index.html', { waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 600));

  await page.click('#btnSettings');
  await new Promise(r => setTimeout(r, 300));
  await page.click('[data-act="import-excel"]');
  await new Promise(r => setTimeout(r, 200));

  const input = await page.$('#fileImport');
  await input.uploadFile('/downloads/كل_العهد-d0d057a4-f72cd14a.xlsx');
  await new Promise(r => setTimeout(r, 1200));

  const summary = await page.$eval('.import-summary', el => el.textContent.replace(/\s+/g, ' ').trim());
  const rows = await page.$$eval('.import-table tbody tr', els => els.length);
  console.log('PREVIEW SUMMARY:', summary);
  console.log('PREVIEW ROWS:', rows);
  await page.screenshot({ path: '/tmp/shot-04-import.png', fullPage: true });

  await page.click('#confirmImport');
  await new Promise(r => setTimeout(r, 800));

  const open = await page.$eval('#openBadge', el => el.textContent.trim());
  const closed = await page.$eval('#closedBadge', el => el.textContent.trim());
  const stats = await page.$eval('#homeStats', el => el.textContent.replace(/\s+/g, ' ').trim());
  console.log('AFTER IMPORT -> open:', open, 'closed:', closed, '| stats:', stats);
  await page.screenshot({ path: '/tmp/shot-05-imported.png', fullPage: true });

  // totals straight from the app's own store
  const totals = await page.evaluate(() => window.Store.DB.advances.map(a => ({
    no: a.no, amount: a.amount, spent: window.Store.spent(a), remaining: window.Store.remaining(a),
    purchases: a.purchases.length, closed: !!a.closedAt
  })));
  console.log('TOTALS:', JSON.stringify(totals));
  console.log('ERRORS:', errors.length ? errors.join(' | ') : 'none');
  await browser.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
