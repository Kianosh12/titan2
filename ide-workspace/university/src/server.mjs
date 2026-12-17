// university/src/server.mjs — JSON API + static host for the university dashboard.
// Contract: JSON in/out, explicit status codes, no hidden state. Data is deterministic seed data.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COURSES, ENROLLMENTS, FACULTIES, STUDENTS, TERMS, facultyName } from './data.mjs';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};

const courseById = new Map(COURSES.map((c) => [c.id, c]));
const enrollmentsByStudent = new Map();
for (const e of ENROLLMENTS) {
  if (!enrollmentsByStudent.has(e.studentId)) enrollmentsByStudent.set(e.studentId, []);
  enrollmentsByStudent.get(e.studentId).push(e);
}

function gpaOf(studentId) {
  const rows = (enrollmentsByStudent.get(studentId) ?? []).filter((e) => e.grade !== null);
  const credits = rows.reduce((a, e) => a + (courseById.get(e.courseId)?.credits ?? 0), 0);
  if (credits === 0) return null;
  const points = rows.reduce((a, e) => a + e.grade * (courseById.get(e.courseId)?.credits ?? 0), 0);
  return Math.round((points / credits) * 100) / 100;
}

function creditsEarned(studentId) {
  return (enrollmentsByStudent.get(studentId) ?? [])
    .filter((e) => e.grade !== null && e.grade >= 10)
    .reduce((a, e) => a + (courseById.get(e.courseId)?.credits ?? 0), 0);
}

const studentRow = (s) => ({
  ...s,
  facultyName: facultyName(s.faculty),
  gpa: gpaOf(s.id),
  creditsEarned: creditsEarned(s.id),
  courseCount: (enrollmentsByStudent.get(s.id) ?? []).length,
});

function summary() {
  const rows = STUDENTS.map(studentRow);
  const graded = rows.filter((r) => r.gpa !== null);
  const avgGpa = graded.length
    ? Math.round((graded.reduce((a, r) => a + r.gpa, 0) / graded.length) * 100) / 100
    : null;
  const seatCapacity = COURSES.reduce((a, c) => a + c.capacity, 0);
  return {
    students: STUDENTS.length,
    activeStudents: STUDENTS.filter((s) => s.status === 'فعال').length,
    graduated: STUDENTS.filter((s) => s.status === 'فارغ‌التحصیل').length,
    probation: STUDENTS.filter((s) => s.status === 'مشروط').length,
    courses: COURSES.length,
    professors: new Set(COURSES.map((c) => c.instructor)).size,
    enrollments: ENROLLMENTS.length,
    gradedEnrollments: ENROLLMENTS.filter((e) => e.grade !== null).length,
    capacity: seatCapacity,
    seatsUsed: ENROLLMENTS.length,
    capacityUsedPct: Math.round((ENROLLMENTS.length / seatCapacity) * 1000) / 10,
    avgGpa,
  };
}

function facultyBreakdown() {
  const rows = STUDENTS.map(studentRow);
  return FACULTIES.map((f) => {
    const mine = rows.filter((r) => r.faculty === f.id);
    const graded = mine.filter((r) => r.gpa !== null);
    return {
      id: f.id,
      name: f.name,
      students: mine.length,
      courses: COURSES.filter((c) => c.faculty === f.id).length,
      enrollments: ENROLLMENTS.filter((e) => courseById.get(e.courseId)?.faculty === f.id).length,
      avgGpa: graded.length
        ? Math.round((graded.reduce((a, r) => a + r.gpa, 0) / graded.length) * 100) / 100
        : null,
    };
  });
}

function termBreakdown() {
  return TERMS.map((t) => {
    const rows = ENROLLMENTS.filter((e) => e.term === t.id);
    const graded = rows.filter((e) => e.grade !== null);
    return {
      id: t.id,
      name: t.name,
      enrollments: rows.length,
      graded: graded.length,
      avgGrade: graded.length
        ? Math.round((graded.reduce((a, e) => a + e.grade, 0) / graded.length) * 100) / 100
        : null,
    };
  });
}

function listStudents(query) {
  const q = (query.q ?? '').trim().toLowerCase();
  const faculty = query.faculty || null;
  let rows = STUDENTS.map(studentRow);
  if (faculty) rows = rows.filter((r) => r.faculty === faculty);
  if (query.status) rows = rows.filter((r) => r.status === query.status);
  if (q) rows = rows.filter((r) => r.name.toLowerCase().includes(q) || r.studentNo.includes(q));
  rows.sort((a, b) => (b.gpa ?? -1) - (a.gpa ?? -1));
  const limit = Math.min(Math.max(Number(query.limit ?? 50) || 50, 1), 100);
  const offset = Math.max(Number(query.offset ?? 0) || 0, 0);
  return { total: rows.length, limit, offset, items: rows.slice(offset, offset + limit) };
}

function studentDetail(id) {
  const s = STUDENTS.find((x) => x.id === id);
  if (!s) return null;
  const rows = (enrollmentsByStudent.get(id) ?? []).map((e) => {
    const c = courseById.get(e.courseId);
    return { ...e, courseCode: c.code, courseTitle: c.title, credits: c.credits, instructor: c.instructor };
  });
  return { ...studentRow(s), enrollments: rows };
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname.replace(/\/+$/, '') || '/';
    const q = Object.fromEntries(url.searchParams.entries());

    const json = (status, body) => {
      const text = JSON.stringify(body);
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(text);
    };

    try {
      if (req.method === 'GET' && !p.startsWith('/api')) {
        const rel = p === '/' ? 'index.html' : p.slice(1);
        const file = path.resolve(PUBLIC_DIR, rel);
        if (file.startsWith(PUBLIC_DIR)) {
          try {
            const buf = await readFile(file);
            res.writeHead(200, {
              'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
              'cache-control': p === '/' ? 'no-store' : 'public, max-age=300',
            });
            res.end(buf);
            return;
          } catch { /* fall through to the JSON 404 */ }
        }
      }

      if (req.method !== 'GET') {
        return json(405, { error: { code: 'METHOD_NOT_ALLOWED', message: `${req.method} not allowed; this API is read-only` } });
      }

      if (p === '/api/health') return json(200, { status: 'ok', dataset: 'seed-20261213', records: { students: STUDENTS.length, courses: COURSES.length, enrollments: ENROLLMENTS.length } });
      if (p === '/api/summary') return json(200, summary());
      if (p === '/api/faculties') return json(200, { items: facultyBreakdown() });
      if (p === '/api/terms') return json(200, { items: termBreakdown() });
      if (p === '/api/courses') return json(200, { items: COURSES.map((c) => ({ ...c, facultyName: facultyName(c.faculty), enrolled: ENROLLMENTS.filter((e) => e.courseId === c.id).length })) });
      if (p === '/api/students') return json(200, listStudents(q));

      const m = p.match(/^\/api\/students\/(\d+)$/);
      if (m) {
        const detail = studentDetail(Number(m[1]));
        if (!detail) return json(404, { error: { code: 'NOT_FOUND', message: `student ${m[1]} was not found` } });
        return json(200, detail);
      }

      return json(404, { error: { code: 'NO_ROUTE', message: `no route for ${req.method} ${p}` } });
    } catch (err) {
      return json(500, { error: { code: 'INTERNAL', message: String(err.message ?? err) } });
    }
  });
}

if (process.argv[1] && process.argv[1].endsWith('server.mjs')) {
  const port = Number(process.env.PORT ?? 4188);
  createServer().listen(port, '127.0.0.1', () => {
    console.log(JSON.stringify({ listening: `http://127.0.0.1:${port}`, students: STUDENTS.length }));
  });
}
