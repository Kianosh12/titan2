// university/tests/api.test.mjs — run with: node --test university/tests
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/server.mjs';
import { COURSES, ENROLLMENTS, STUDENTS } from '../src/data.mjs';

let server, base;

before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const get = async (p) => {
  const r = await fetch(base + p);
  const type = r.headers.get('content-type') ?? '';
  return { status: r.status, body: type.includes('json') ? await r.json() : await r.text(), type };
};

test('health reports the seed dataset size', async () => {
  const { status, body } = await get('/api/health');
  assert.equal(status, 200);
  assert.equal(body.status, 'ok');
  assert.deepEqual(body.records, {
    students: STUDENTS.length,
    courses: COURSES.length,
    enrollments: ENROLLMENTS.length,
  });
});

test('summary is internally consistent', async () => {
  const { status, body } = await get('/api/summary');
  assert.equal(status, 200);
  assert.equal(body.students, STUDENTS.length);
  assert.equal(body.courses, COURSES.length);
  assert.equal(body.enrollments, ENROLLMENTS.length);
  assert.ok(body.avgGpa >= 10 && body.avgGpa <= 20, `avgGpa out of range: ${body.avgGpa}`);
  assert.equal(body.activeStudents + body.graduated + body.probation, body.students);
  assert.ok(body.capacityUsedPct > 0 && body.capacityUsedPct <= 100);
});

test('faculty breakdown covers every student exactly once', async () => {
  const { status, body } = await get('/api/faculties');
  assert.equal(status, 200);
  assert.equal(body.items.length, 6);
  assert.equal(body.items.reduce((a, f) => a + f.students, 0), STUDENTS.length);
  assert.equal(body.items.reduce((a, f) => a + f.enrollments, 0), ENROLLMENTS.length);
  for (const f of body.items) assert.ok(f.avgGpa === null || (f.avgGpa >= 10 && f.avgGpa <= 20));
});

test('term breakdown adds up to all enrollments', async () => {
  const { body } = await get('/api/terms');
  assert.equal(body.items.length, 2);
  assert.equal(body.items.reduce((a, t) => a + t.enrollments, 0), ENROLLMENTS.length);
  for (const t of body.items) assert.ok(t.graded <= t.enrollments);
});

test('student list is sorted by GPA descending and paginates', async () => {
  const { status, body } = await get('/api/students?limit=5');
  assert.equal(status, 200);
  assert.equal(body.total, STUDENTS.length);
  assert.equal(body.items.length, 5);
  for (let i = 1; i < body.items.length; i++) {
    assert.ok((body.items[i - 1].gpa ?? -1) >= (body.items[i].gpa ?? -1), 'not sorted by gpa');
  }
  const page2 = await get('/api/students?limit=5&offset=5');
  assert.notEqual(page2.body.items[0].id, body.items[0].id);
});

test('filters narrow the result set correctly', async () => {
  const fac = await get('/api/students?faculty=med&limit=100');
  assert.ok(fac.body.total > 0);
  assert.ok(fac.body.items.every((s) => s.faculty === 'med'));

  const one = STUDENTS[0];
  const q = await get(`/api/students?q=${encodeURIComponent(one.studentNo)}`);
  assert.equal(q.body.total, 1);
  assert.equal(q.body.items[0].id, one.id);

  const status = await get('/api/students?status=' + encodeURIComponent('مشروط') + '&limit=100');
  assert.ok(status.body.items.every((s) => s.status === 'مشروط'));
});

test('bad limits are clamped, not fatal', async () => {
  const { status, body } = await get('/api/students?limit=99999');
  assert.equal(status, 200);
  assert.equal(body.limit, 100);
  const neg = await get('/api/students?offset=-5');
  assert.equal(neg.body.offset, 0);
});

test('student detail includes enrollments and computed GPA', async () => {
  const s = STUDENTS[0];
  const { status, body } = await get(`/api/students/${s.id}`);
  assert.equal(status, 200);
  assert.equal(body.id, s.id);
  assert.ok(Array.isArray(body.enrollments) && body.enrollments.length > 0);
  assert.ok(body.enrollments.every((e) => e.courseCode && e.credits > 0));

  const graded = body.enrollments.filter((e) => e.grade !== null);
  if (graded.length) {
    const credits = graded.reduce((a, e) => a + e.credits, 0);
    const expected = Math.round((graded.reduce((a, e) => a + e.grade * e.credits, 0) / credits) * 100) / 100;
    assert.equal(body.gpa, expected, 'GPA is not credit-weighted');
  }
});

test('unknown student and unknown route both 404 with error codes', async () => {
  const s = await get('/api/students/99999');
  assert.equal(s.status, 404);
  assert.equal(s.body.error.code, 'NOT_FOUND');
  const r = await get('/api/nope');
  assert.equal(r.status, 404);
  assert.equal(r.body.error.code, 'NO_ROUTE');
});

test('non-GET requests are rejected with 405', async () => {
  const r = await fetch(base + '/api/students', { method: 'POST', body: '{}' });
  assert.equal(r.status, 405);
  assert.equal((await r.json()).error.code, 'METHOD_NOT_ALLOWED');
});

test('dashboard page is served as HTML', async () => {
  const { status, body, type } = await get('/');
  assert.equal(status, 200);
  assert.match(type, /text\/html/);
  assert.match(body, /داشبورد دانشگاه/);
});

test('path traversal cannot escape the public directory', async () => {
  const r = await fetch(base + '/../package.json');
  assert.ok([404, 200].includes(r.status));
  if (r.status === 200) {
    const t = await r.text();
    assert.ok(t.includes('داشبورد'), 'served something outside public/');
  }
});
