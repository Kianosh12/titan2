// university/src/data.mjs — deterministic seed dataset for the university dashboard.
// No external data source: every record is generated here from a fixed seed, so tests are reproducible.

function mulberry32(a) {
  return function rand() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20261213);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const int = (min, max) => min + Math.floor(rand() * (max - min + 1));

export const FACULTIES = [
  { id: 'eng', name: 'فنی و مهندسی' },
  { id: 'sci', name: 'علوم پایه' },
  { id: 'hum', name: 'علوم انسانی' },
  { id: 'med', name: 'پزشکی' },
  { id: 'mgt', name: 'مدیریت و اقتصاد' },
  { id: 'art', name: 'هنر و معماری' },
];

const FIRST = ['علی', 'سارا', 'محمد', 'نگار', 'رضا', 'مریم', 'حسین', 'زهرا', 'امیر', 'فاطمه',
  'کیان', 'نازنین', 'پارسا', 'الهام', 'بهنام', 'شیما', 'سینا', 'آیدا', 'میثم', 'رها'];
const LAST = ['احمدی', 'کریمی', 'موسوی', 'رحیمی', 'حسینی', 'صادقی', 'نوری', 'جعفری', 'شریفی', 'قاسمی',
  'عبدی', 'فرهادی', 'کاظمی', 'مرادی', 'یوسفی', 'بهرامی', 'سلطانی', 'امینی'];

export const COURSES = [
  { code: 'CE101', title: 'مبانی برنامه‌نویسی', faculty: 'eng', credits: 3, instructor: 'دکتر فرهادی' },
  { code: 'CE210', title: 'ساختمان داده‌ها', faculty: 'eng', credits: 3, instructor: 'دکتر کاظمی' },
  { code: 'CE320', title: 'پایگاه داده', faculty: 'eng', credits: 3, instructor: 'دکتر رحیمی' },
  { code: 'MA101', title: 'ریاضی عمومی ۱', faculty: 'sci', credits: 4, instructor: 'دکتر امینی' },
  { code: 'PH110', title: 'فیزیک پایه', faculty: 'sci', credits: 3, instructor: 'دکتر نوری' },
  { code: 'PS120', title: 'روان‌شناسی عمومی', faculty: 'hum', credits: 2, instructor: 'دکتر صادقی' },
  { code: 'FA130', title: 'ادبیات معاصر', faculty: 'hum', credits: 2, instructor: 'دکتر شریفی' },
  { code: 'MD201', title: 'آناتومی انسانی', faculty: 'med', credits: 4, instructor: 'دکتر موسوی' },
  { code: 'MD310', title: 'فیزیولوژی', faculty: 'med', credits: 3, instructor: 'دکتر حسینی' },
  { code: 'MG101', title: 'اصول حسابداری', faculty: 'mgt', credits: 3, instructor: 'دکتر مرادی' },
  { code: 'MG220', title: 'مدیریت پروژه', faculty: 'mgt', credits: 2, instructor: 'دکتر یوسفی' },
  { code: 'AR110', title: 'مبانی طراحی معماری', faculty: 'art', credits: 3, instructor: 'دکتر بهرامی' },
].map((c, i) => ({ id: i + 1, ...c, capacity: int(25, 45) }));

export const TERMS = [
  { id: '1403-1', name: 'نیم‌سال اول ۱۴۰۳' },
  { id: '1403-2', name: 'نیم‌سال دوم ۱۴۰۳' },
];

// Real faculties are not equally sized, so students are drawn with weights.
const FACULTY_WEIGHTS = [0.27, 0.19, 0.16, 0.17, 0.14, 0.07];
function pickFaculty() {
  const r = rand();
  let acc = 0;
  for (let i = 0; i < FACULTIES.length; i++) {
    acc += FACULTY_WEIGHTS[i];
    if (r <= acc) return FACULTIES[i].id;
  }
  return FACULTIES[FACULTIES.length - 1].id;
}

export const STUDENTS = Array.from({ length: 48 }, (_, i) => {
  const faculty = pickFaculty();
  const statusRoll = rand();
  return {
    id: i + 1,
    studentNo: `40${String(100000 + i * 7)}`,
    name: `${pick(FIRST)} ${pick(LAST)}`,
    faculty,
    entryYear: 1400 + (i % 4),
    status: statusRoll > 0.9 ? 'مشروط' : statusRoll > 0.82 ? 'فارغ‌التحصیل' : 'فعال',
  };
});

// Enrollments: 3-6 courses per student, mostly inside the student's faculty.
export const ENROLLMENTS = [];
let enrollmentId = 1;
for (const s of STUDENTS) {
  const own = COURSES.filter((c) => c.faculty === s.faculty);
  const other = COURSES.filter((c) => c.faculty !== s.faculty);
  const take = int(3, 6);
  const chosen = new Map();
  while (chosen.size < Math.min(take, COURSES.length)) {
    const c = rand() < 0.75 && own.length ? pick(own) : pick(other);
    if (!chosen.has(c.id)) chosen.set(c.id, c);
  }
  for (const c of chosen.values()) {
    const term = rand() < 0.55 ? TERMS[0].id : TERMS[1].id;
    const finished = term === TERMS[0].id || rand() < 0.5;
    // graded 10..20 with a realistic spread; null means still in progress.
    const grade = finished ? Math.round((10 + rand() * 10) * 4) / 4 : null;
    ENROLLMENTS.push({ id: enrollmentId++, studentId: s.id, courseId: c.id, term, grade });
  }
}

export const STATUS_LABELS = { active: 'فعال', graduated: 'فارغ‌التحصیل', probation: 'مشروط' };

export function facultyName(id) {
  return FACULTIES.find((f) => f.id === id)?.name ?? id;
}
