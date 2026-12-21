const puppeteer = require('puppeteer');
const fs = require('fs');
(async () => {
  const browser = await puppeteer.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  const html = fs.readFileSync('/tmp/receipt.html', 'utf8');
  await page.setContent(html, { waitUntil: 'load' });
  await page.pdf({ path: '/tmp/receipt.pdf', format: 'A5', printBackground: true, preferCSSPageSize: true });
  await browser.close();
  console.log('pdf written');
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
