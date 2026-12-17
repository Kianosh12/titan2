// scripts/seed-dashboard.mjs — populate a real database with a Persian demo ledger.
// Uses only the public domain functions, so every row obeys the same rules as the API.
// Re-running is a no-op once accounts exist (this is demo content, not fixtures for tests).
import { openDb, DEFAULT_DB_PATH } from '../src/db/migrate.mjs';
import {
  createAccount, createCategory, createParty, createTransaction, createTransfer,
} from '../src/domain/ledger.mjs';
import { createInvoice, recordPayment } from '../src/domain/invoices.mjs';

const db = openDb(DEFAULT_DB_PATH);

const existing = db.prepare('SELECT COUNT(*) AS count FROM accounts').get().count;
if (existing > 0) {
  console.log(JSON.stringify({ seeded: false, reason: 'accounts already present', accounts: existing }));
  process.exit(0);
}

const bank = createAccount(db, { name: 'حساب جاری بانک ملت', kind: 'bank', openingBalance: 120000000 });
const cash = createAccount(db, { name: 'صندوق فروشگاه', kind: 'cash', openingBalance: 15000000 });

const catSales = createCategory(db, { name: 'فروش محصول', type: 'income' });
const catService = createCategory(db, { name: 'خدمات مشاوره', type: 'income' });
const catRent = createCategory(db, { name: 'اجاره محل', type: 'expense' });
const catPayroll = createCategory(db, { name: 'حقوق و دستمزد', type: 'expense' });
const catMarketing = createCategory(db, { name: 'بازاریابی', type: 'expense' });
const catUtilities = createCategory(db, { name: 'آب و برق و گاز', type: 'expense' });

const customerA = createParty(db, { name: 'شرکت آریا تجارت', kind: 'customer' });
const customerB = createParty(db, { name: 'فروشگاه خانه سبز', kind: 'customer' });
const supplierA = createParty(db, { name: 'تأمین‌کننده پارس کالا', kind: 'supplier' });

const rows = [
  ['income', '2025-09-03', 'فروش عمده پاییز', catSales.id, customerA.id, bank.id, 480000000],
  ['expense', '2025-09-05', 'اجاره شهریور', catRent.id, null, bank.id, 60000000],
  ['expense', '2025-09-12', 'حقوق کارکنان شهریور', catPayroll.id, null, bank.id, 180000000],
  ['income', '2025-09-20', 'قرارداد مشاوره', catService.id, customerB.id, cash.id, 95000000],
  ['expense', '2025-10-02', 'کمپین تبلیغاتی مهر', catMarketing.id, null, bank.id, 42000000],
  ['income', '2025-10-08', 'فروش خرده‌فروشی', catSales.id, customerB.id, cash.id, 165000000],
  ['expense', '2025-10-11', 'اجاره مهر', catRent.id, null, bank.id, 60000000],
  ['expense', '2025-10-19', 'قبض آب و برق', catUtilities.id, supplierA.id, bank.id, 12500000],
  ['income', '2025-10-27', 'پروژه نرم‌افزاری', catService.id, customerA.id, bank.id, 320000000],
  ['expense', '2025-11-04', 'حقوق کارکنان مهر', catPayroll.id, null, bank.id, 190000000],
  ['income', '2025-11-09', 'فروش آبان', catSales.id, customerA.id, bank.id, 275000000],
  ['expense', '2025-11-15', 'تبلیغات آبان', catMarketing.id, null, bank.id, 38000000],
  ['expense', '2025-11-22', 'اجاره آبان', catRent.id, null, bank.id, 60000000],
  ['income', '2025-12-02', 'فروش آذر', catSales.id, customerB.id, cash.id, 210000000],
  ['income', '2025-12-06', 'مشاوره آذر', catService.id, customerA.id, bank.id, 140000000],
  ['expense', '2025-12-08', 'قبض آب و برق آذر', catUtilities.id, supplierA.id, bank.id, 15800000],
];

for (const [type, occurredOn, description, categoryId, partyId, accountId, amount] of rows) {
  createTransaction(db, { type, occurredOn, description, categoryId, partyId, accountId, amount });
}

createTransfer(db, {
  fromAccountId: bank.id,
  toAccountId: cash.id,
  amount: 45000000,
  occurredOn: '2025-10-05',
  description: 'تقویت صندوق فروشگاه',
});

const invoices = [
  { party: customerA, occurredOn: '2025-10-15', dueOn: '2025-11-15', number: 'INV-1001', lines: [{ description: 'سفارش عمده', amount: 420000000 }], payment: 420000000 },
  { party: customerB, occurredOn: '2025-11-02', dueOn: '2025-12-02', number: 'INV-1002', lines: [{ description: 'تحویل کالا', amount: 180000000 }], payment: 90000000 },
  { party: customerA, occurredOn: '2025-11-20', dueOn: '2025-12-20', number: 'INV-1003', lines: [{ description: 'پروژه پیاده‌سازی', amount: 260000000 }, { description: 'پشتیبانی سالانه', amount: 40000000 }], payment: 0 },
  { party: customerB, occurredOn: '2025-12-01', dueOn: '2025-12-25', number: 'INV-1004', lines: [{ description: 'سفارش کوچک', amount: 75000000 }], payment: 0 },
];

for (const invoice of invoices) {
  const created = createInvoice(db, {
    partyId: invoice.party.id,
    issueDate: invoice.occurredOn,
    dueDate: invoice.dueOn,
    number: invoice.number,
    lines: invoice.lines,
  });
  if (invoice.payment > 0) {
    recordPayment(db, created.id, {
      amount: invoice.payment,
      idempotencyKey: `seed-${invoice.number}`,
      paidAt: invoice.occurredOn,
    });
  }
}

const summary = {
  seeded: true,
  accounts: db.prepare('SELECT COUNT(*) AS c FROM accounts').get().c,
  transactions: db.prepare('SELECT COUNT(*) AS c FROM transactions').get().c,
  invoices: db.prepare('SELECT COUNT(*) AS c FROM invoices').get().c,
  payments: db.prepare('SELECT COUNT(*) AS c FROM payments').get().c,
};
console.log(JSON.stringify(summary));
