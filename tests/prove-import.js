const fs = require('fs');
const XLSX = require('../vendor/xlsx.full.min.js');
const IMP = require('../import.js');

const file = '/downloads/كل_العهد-d0d057a4-f72cd14a.xlsx';
const parsed = IMP.parseWorkbook(XLSX, fs.readFileSync(file));

const fmt = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('en-US'));
const dt = (iso) => iso ? new Date(iso).toLocaleString('en-GB', { hour12: false }) : '—';

console.log('advances parsed: ' + parsed.advances.length);
console.log('');
console.log('no | المستلم | فتحت | قفلت | المبلغ | عدد | المصروف | المتبقي | الشيت: المصروف/المتبقي | تطابق');
console.log('---');

let totSpent = 0, totPurch = 0;
for (const a of parsed.advances) {
  const plan = IMP.planImport({ advances: [a], warnings: [] }, []);
  const it = plan.items[0];
  totSpent += it.spent; totPurch += a.purchases.length;
  const ok = (a.sheetSpent === null ? '?' : (Math.abs(a.sheetSpent - it.spent) < 0.009 ? 'OK' : 'MISMATCH')) +
             '/' + (a.sheetRemaining === null ? '?' : (Math.abs(a.sheetRemaining - it.remaining) < 0.009 ? 'OK' : 'MISMATCH'));
  console.log([a.no, a.recipient || '—', dt(a.openedAt), dt(a.closedAt), fmt(a.amount), a.purchases.length,
    fmt(it.spent), fmt(it.remaining), fmt(a.sheetSpent) + '/' + fmt(a.sheetRemaining), ok].join(' | '));
}
console.log('---');
console.log('TOTAL purchases: ' + totPurch + '   TOTAL spent: ' + fmt(totSpent));
console.log('');
if (parsed.warnings.length) {
  console.log('warnings (' + parsed.warnings.length + '):');
  parsed.warnings.forEach(w => console.log(' - ' + w));
} else {
  console.log('warnings: none');
}
console.log('');
// idempotency: run the plan again with everything already imported
const asExisting = parsed.advances.map(a => ({ no: a.no, openedAt: a.openedAt }));
const second = IMP.planImport(parsed, asExisting);
console.log('second import against the same data -> new: ' + second.totals.newAdvances +
  ', skipped: ' + second.totals.skipped + ', purchases that would be created: ' + second.totals.purchases);
