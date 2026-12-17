// بررسی ایستا روی داشبورد مالی: dir/lang، توکن‌های نارنجی، ساختار کارت‌های KPI، نمودار، جدول و fixture.
import { readFileSync } from 'node:fs';

const html = readFileSync('index.html', 'utf8');
const dataSrc = readFileSync('data/finance-data.js', 'utf8');

const sandbox = {};
new Function('window', dataSrc + ';return window;')(sandbox);
const data = sandbox.FINANCE_DATA;

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

check('html dir=rtl', /<html[^>]*\bdir="rtl"/.test(html));
check('html lang=fa', /<html[^>]*\blang="fa"/.test(html));

const tokens = [...html.matchAll(/--orange-\d+:\s*(#[0-9A-Fa-f]{6})/g)].map((m) => m[1]);
check('>=3 orange hex tokens', tokens.length >= 3, tokens.join(','));

check('kpi card markup present', html.includes('class="kpi-card"'));
check('chart has aria-label source', html.includes('aria-label=') && html.includes('role="img"'));
check('table headers date/desc/amount', ['تاریخ', 'شرح', 'مبلغ'].every((h) => html.includes(h)));
check('data script linked', html.includes('data/finance-data.js'));

check('fixture >=4 KPIs', Array.isArray(data.kpis) && data.kpis.length >= 4, String(data.kpis?.length));
check('fixture >=6 series points', Array.isArray(data.series) && data.series.length >= 6, String(data.series?.length));
check('fixture >=5 transactions', Array.isArray(data.transactions) && data.transactions.length >= 5, String(data.transactions?.length));

const failed = checks.filter((c) => !c.ok);
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ' :: ' + c.detail : ''}`);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
