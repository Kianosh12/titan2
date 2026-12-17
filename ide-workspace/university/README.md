# داشبورد دانشگاه (University Dashboard)

داشبورد فارسی/RTL برای داده‌های آموزشی: دانشجویان، دروس، ثبت‌نام، معدل.
بدون وابستگی خارجی — فقط Node.js (بدون npm install).

## اجرا
```bash
node university/src/server.mjs        # http://127.0.0.1:4188
PORT=5000 node university/src/server.mjs
```

## تست
```bash
node --test university/tests/*.test.mjs      # 12 تست
node university/scripts/browser-check.mjs     # بررسی مرورگری (نیاز به puppeteer-core در ریشهٔ پروژه)
```

## API (فقط خواندنی)
| مسیر | توضیح |
|---|---|
| `GET /api/health` | وضعیت و اندازهٔ دیتاست |
| `GET /api/summary` | شاخص‌های کلان (دانشجو، فعال، دروس، استاد، معدل، ظرفیت) |
| `GET /api/faculties` | تفکیک دانشکده‌ها |
| `GET /api/terms` | ثبت‌نام هر نیم‌سال |
| `GET /api/courses` | دروس با ظرفیت و تعداد ثبت‌نام |
| `GET /api/students?q=&faculty=&status=&limit=&offset=` | فهرست دانشجویان با معدل، مرتب بر اساس معدل |
| `GET /api/students/:id` | جزئیات دانشجو + ثبت‌نام‌ها |

`limit` حداکثر ۱۰۰ (مقادیر بزرگ‌تر بریده می‌شوند)، `offset` منفی صفر می‌شود.
خطاها همیشه JSON با `error.code` هستند: `NO_ROUTE`، `NOT_FOUND`، `METHOD_NOT_ALLOWED`.

## داده
`src/data.mjs` دیتاست را با PRNG با seed ثابت (۲۰۲۶۱۲۱۳) می‌سازد: ۴۸ دانشجو، ۱۲ درس، ۲۱۱ ثبت‌نام، ۶ دانشکده.
تصادفی‌سازی با seed یعنی تست‌ها تکرارپذیرند.

## معدل
میانگین وزنی نمرات (۰–۲۰) بر اساس تعداد واحد هر درس؛ ثبت‌نام‌های بدون نمره (در حال گذراندن) در معدل حساب نمی‌شوند.
