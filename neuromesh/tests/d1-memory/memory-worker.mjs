// NeuroMesh Phase 6 — local D1 test worker (memory).
// A thin, deterministic executor over the real local D1 binding. It is a test
// harness only: it has no product logic and must never be deployed.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return Response.json({ ok: true });
    if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });

    let body;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: 'body must be JSON' }, { status: 400 });
    }

    const statements = Array.isArray(body.statements) ? body.statements : [];
    try {
      if (url.pathname === '/batch') {
        const prepared = statements.map((entry) => env.DB.prepare(entry.sql).bind(...(entry.params ?? [])));
        const results = await env.DB.batch(prepared);
        return Response.json({ results: results.map(safeResult) });
      }
      if (url.pathname === '/all') {
        const entry = statements[0];
        const result = await env.DB.prepare(entry.sql).bind(...(entry.params ?? [])).all();
        return Response.json({ result: safeResult(result) });
      }
      if (url.pathname === '/first') {
        const entry = statements[0];
        const row = await env.DB.prepare(entry.sql).bind(...(entry.params ?? [])).first();
        return Response.json({ row: row ?? null });
      }
      return Response.json({ error: 'unknown endpoint' }, { status: 404 });
    } catch (error) {
      return Response.json({ error: String(error?.message ?? error) }, { status: 500 });
    }
  },
};

function safeResult(result) {
  const meta = result?.meta ?? {};
  return {
    success: Boolean(result?.success),
    results: Array.isArray(result?.results) ? result.results : [],
    meta: {
      changes: meta.changes ?? null,
      rows_written: meta.rows_written ?? null,
      rows_read: meta.rows_read ?? null,
    },
  };
}
