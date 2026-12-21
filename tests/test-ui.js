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
  await page.screenshot({ path: '/tmp/shot-01-empty.png' });

  await page.click('#btnOpenAdvance');
  await new Promise(r => setTimeout(r, 300));
  await page.type('#newAmount', '1000');
  await page.type('#newRecipient', 'منسي');
  await page.type('#newProject', 'عهده');
  await page.click('#newAdvanceForm button[type=submit]');
  await new Promise(r => setTimeout(r, 400));

  const purchases = [
    ['حجاب هاوس المحله 4005925', '140'],
    ['سكر', '70'],
    ['لبن 1.5', '85'],
    ['بن', '160'],
    ['سوزان', '130'],
    ['باقة تليفون المبيعات', '180']
  ];
  for (const [name, price] of purchases) {
    await page.type('#purName', name);
    await page.type('#purPrice', price);
    await page.click('#addPurchaseForm button[type=submit]');
    await new Promise(r => setTimeout(r, 180));
  }

  const summary = await page.$eval('.summary-value', el => el.textContent.trim());
  const spentLine = await page.$eval('.summary-spent', el => el.textContent.replace(/\s+/g, ' ').trim());
  const count = await page.$$eval('.purchase', els => els.length);
  console.log('REMAINING:', summary, '| SPENT:', spentLine, '| ROWS:', count);
  await page.screenshot({ path: '/tmp/shot-02-detail.png', fullPage: true });

  const html = await page.evaluate(() => window.OhdaDebug.buildReceiptHtml(window.Store.openAdvances()[0]));
  require('fs').writeFileSync('/tmp/receipt.html', html);

  await page.click('[data-act="close-advance"]');
  await new Promise(r => setTimeout(r, 300));
  await page.click('#confirmOk');
  await new Promise(r => setTimeout(r, 400));
  console.log('AFTER CLOSE open=', await page.$eval('#openBadge', e => e.textContent.trim()),
              'closed=', await page.$eval('#closedBadge', e => e.textContent.trim()));
  await page.click('#btnBack');
  await new Promise(r => setTimeout(r, 300));
  await page.type('#closedSearch', 'منسي');
  await new Promise(r => setTimeout(r, 250));
  console.log('SEARCH ROWS:', await page.$$eval('.adv-row', els => els.length));
  await page.screenshot({ path: '/tmp/shot-03-home.png', fullPage: true });

  console.log('ERRORS:', errors.length ? errors.join(' | ') : 'none');
  await browser.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
