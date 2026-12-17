/* دادهٔ نمونهٔ ثابت داشبورد مالی — منبع حقیقت واحد مقادیر نمایشی.
 * واحد پول: تومان. جمع سری زمانی برابر KPI «درآمد کل» است.
 */
window.FINANCE_DATA = {
  currency: 'تومان',
  monthSpan: 'فروردین تا آبان ۱۴۰۴',
  kpis: [
    { id: 'revenue',  label: 'درآمد کل',   value: 482500000, delta: 12.4,  good: true  },
    { id: 'expenses', label: 'هزینه کل',   value: 301200000, delta: 8.1,   good: false },
    { id: 'net',      label: 'سود خالص',   value: 181300000, delta: 18.7,  good: true  },
    { id: 'cash',     label: 'مانده نقدی', value: 96400000,  delta: -3.2,  good: true  }
  ],
  series: [
    { label: 'فروردین', value: 45000000 },
    { label: 'اردیبهشت', value: 52000000 },
    { label: 'خرداد',   value: 58000000 },
    { label: 'تیر',     value: 61000000 },
    { label: 'مرداد',   value: 64000000 },
    { label: 'شهریور',  value: 66000000 },
    { label: 'مهر',     value: 68000000 },
    { label: 'آبان',    value: 68500000 }
  ],
  transactions: [
    { date: '۱۴۰۴/۰۸/۰۳', description: 'فروش نرم‌افزار — قرارداد سازمانی', amount: 120000000 },
    { date: '۱۴۰۴/۰۸/۰۵', description: 'پرداخت اجاره دفتر',               amount: 28000000  },
    { date: '۱۴۰۴/۰۸/۰۹', description: 'حقوق تیم محصول',                   amount: 62000000  },
    { date: '۱۴۰۴/۰۸/۱۲', description: 'درآمد پشتیبانی سالانه',            amount: 45000000  },
    { date: '۱۴۰۴/۰۸/۱۸', description: 'خرید زیرساخت ابری',                amount: 17500000  },
    { date: '۱۴۰۴/۰۸/۲۲', description: 'مشاوره پیاده‌سازی',                 amount: 33000000  }
  ]
};
