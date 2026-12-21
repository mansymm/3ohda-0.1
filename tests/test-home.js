const puppeteer = require('puppeteer');
(async () => {
  const browser = await puppeteer.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 430, height: 940, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  await page.goto('http://127.0.0.1:8899/index.html', { waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 600));

  await page.click('#btnSettings');
  await new Promise(r => setTimeout(r, 300));
  await page.click('[data-act="import-excel"]');
  await new Promise(r => setTimeout(r, 200));
  const input = await page.$('#fileImport');
  await input.uploadFile('/downloads/كل_العهد-d0d057a4-f72cd14a.xlsx');
  await new Promise(r => setTimeout(r, 1200));
  await page.click('#confirmImport');
  await new Promise(r => setTimeout(r, 800));

  console.log('STRIP:', await page.$eval('.strip-card', el => el.textContent.replace(/\s+/g, ' ').trim()));
  console.log('CLOSED (empty search):', await page.$$eval('#closedList .adv-row', els => els.length), 'rows');
  await page.screenshot({ path: '/tmp/shot-06-home-empty-search.png', fullPage: true });

  await page.type('#closedSearch', 'منسي');
  await new Promise(r => setTimeout(r, 300));
  console.log('CLOSED (search):', await page.$$eval('#closedList .adv-row', els => els.length), 'rows');
  await page.click('#closedSearch', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await new Promise(r => setTimeout(r, 300));

  await page.click('#openList .adv-card');
  await new Promise(r => setTimeout(r, 400));
  await page.type('#purName', 'اختبار');
  await page.type('#purPrice', '50');
  await page.click('#addPurchaseForm button[type=submit]');
  await new Promise(r => setTimeout(r, 300));
  const toastBox = await page.$eval('#toast', el => { const r = el.getBoundingClientRect(); return {top: Math.round(r.top), bottom: Math.round(r.bottom)}; });
  const rowBoxes = await page.$$eval('.purchase', els => els.map(e => { const r = e.getBoundingClientRect(); return {top: Math.round(r.top), bottom: Math.round(r.bottom)}; }));
  const covered = rowBoxes.filter(b => b.bottom > toastBox.top && b.top < toastBox.bottom).length;
  const pe = await page.$eval('#toast', el => getComputedStyle(el).pointerEvents);
  console.log('TOAST:', JSON.stringify(toastBox), 'rows under it:', covered, 'pointer-events:', pe);
  await page.click('#btnBack');
  await new Promise(r => setTimeout(r, 300));
  await page.screenshot({ path: '/tmp/shot-07-home-final.png', fullPage: true });
  console.log('ERRORS:', errors.length ? errors.join(' | ') : 'none');
  await browser.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
