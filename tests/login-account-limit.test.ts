import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../server/db';
import { createApi } from '../server/app';

test('wrong passwords from many IPs lock only that account for a while', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rdv-login-limit-'));
  const previousSecret = process.env.WEB_PROXY_SECRET;
  const secret = 'x'.repeat(40);
  process.env.WEB_PROXY_SECRET = secret;
  const db = openDatabase(path.join(directory, 'test.sqlite'));
  const server = createApi({ db, photoDirectory: path.join(directory, 'photos'), requestLimitPerMinute: 10000 }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  // Each request comes from a different visitor address, so the per-IP limit never applies.
  let visitor = 0;
  const call = async (route: string, body: unknown) => (await fetch(base + route, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'X-Rdv-Proxy-Key': secret, 'X-Rdv-Client-Ip': `198.51.100.${++visitor % 250 + 1}` } })).status;
  try {
    for (const email of ['target@example.test', 'other@example.test'])
      assert.equal(await call('/auth/register', { email, displayName: 'Conta', password: 'test-password-only' }), 201);
    for (let i = 0; i < 30; i++) assert.equal(await call('/auth/login', { email: 'target@example.test', password: `wrong-${i}` }), 401);
    // Locked even with the right password, but other accounts are unaffected.
    assert.equal(await call('/auth/login', { email: 'TARGET@example.test', password: 'test-password-only' }), 429);
    assert.equal(await call('/auth/login', { email: 'other@example.test', password: 'test-password-only' }), 200);
  } finally {
    server.close(); db.close?.();
    if (previousSecret === undefined) delete process.env.WEB_PROXY_SECRET; else process.env.WEB_PROXY_SECRET = previousSecret;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
