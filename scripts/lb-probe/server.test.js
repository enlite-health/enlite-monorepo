const test = require('node:test');
const assert = require('node:assert');
const { createServer } = require('./server');

async function withServer(fn) {
  const srv = createServer();
  await new Promise((r) => srv.listen(0, r));
  try {
    await fn(`http://127.0.0.1:${srv.address().port}`);
  } finally {
    srv.close();
  }
}

test('GET /ok -> 200', () =>
  withServer(async (base) => {
    const r = await fetch(`${base}/ok`);
    assert.strictEqual(r.status, 200);
  }));

test('GET /sleep?s=1 -> 200 após ~1 s', () =>
  withServer(async (base) => {
    const t0 = Date.now();
    const r = await fetch(`${base}/sleep?s=1`);
    const dt = Date.now() - t0;
    assert.strictEqual(r.status, 200);
    assert.ok(dt >= 900 && dt < 3000, `demorou ${dt} ms`);
  }));
