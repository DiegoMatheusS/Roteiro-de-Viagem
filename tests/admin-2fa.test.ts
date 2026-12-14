import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApi } from '../server/app';
import { openDatabase } from '../server/db';
import { base32Encode, currentStep, matchTotp, resetAdminTotp, totpCode } from '../server/adminTotp';

test('TOTP segue os vetores da RFC 6238 (SHA-1) e não aceita código repetido', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(totpCode(secret, Math.floor(59 / 30)), '287082');
  assert.equal(totpCode(secret, Math.floor(1111111109 / 30)), '081804');
  assert.equal(totpCode(secret, Math.floor(2000000000 / 30)), '279037');
  const at = 1111111109_000;
  assert.equal(matchTotp(secret, '081804', at), Math.floor(1111111109 / 30));
  assert.equal(matchTotp(secret, '081804', at + 30_000), Math.floor(1111111109 / 30), 'aceita 30 s de atraso do relógio');
  assert.equal(matchTotp(secret, '081804', at + 90_000), null);
  assert.equal(matchTotp(secret, '081804', at, Math.floor(1111111109 / 30)), null, 'mesmo passo não vale duas vezes');
  assert.equal(matchTotp(secret, '12345', at), null);
});

test('login em 2 etapas do admin: opcional, confirmado antes de valer, com recuperação e desativação', async () => {
  const original = { NODE_ENV: process.env.NODE_ENV, PUBLIC_ADMIN_URL: process.env.PUBLIC_ADMIN_URL };
  process.env.NODE_ENV = 'production';
  const origin = 'https://ruavo-admin.example';
  process.env.PUBLIC_ADMIN_URL = origin;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rdv-2fa-'));
  const db = openDatabase(':memory:');
  // O login tem limite de 10 tentativas por IP; um servidor novo (mesmo banco) zera o limite no meio do teste.
  let server!: ReturnType<ReturnType<typeof createApi>['listen']>, base = '';
  const start = async () => {
    server = createApi({ db, photoDirectory: folder }).listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  };
  await start();
  const req = (route: string, options: { cookie?: string; body?: unknown; method?: string } = {}) =>
    fetch(base + '/api' + route, { method: options.method || (options.body ? 'POST' : 'GET'),
      headers: { Origin: origin, ...(options.cookie ? { Cookie: options.cookie } : {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
      body: options.body ? JSON.stringify(options.body) : undefined });
  const cookie = (response: Response) => response.headers.get('set-cookie')!.split(';')[0];
  const email = 'totp-admin@example.com', password = 'Admin-password-for-2fa-123';
  const login = (extra: Record<string, string> = {}) => req('/auth/login', { body: { email, password, ...extra } });
  try {
    assert.equal((await req('/auth/register', { body: { displayName: 'Admin 2FA', email, password } })).status, 201);
    db.prepare("UPDATE users SET role='admin' WHERE email=?").run(email);
    let first = await login();
    assert.equal(first.status, 200, 'sem 2FA o login continua só com senha');
    const session = cookie(first);
    assert.deepEqual(await (await req('/admin/2fa', { cookie: session })).json(), { enabled: false, enabledAt: null, recoveryCodesLeft: 0 });

    assert.equal((await req('/admin/2fa/setup', { cookie: session, body: { currentPassword: 'wrong-password' } })).status, 401);
    const setupAnswer = await req('/admin/2fa/setup', { cookie: session, body: { currentPassword: password } });
    assert.equal(setupAnswer.status, 200);
    const setup = await setupAnswer.json() as { secret: string; otpauthUrl: string };
    assert.match(setup.secret, /^[A-Z2-7]{32}$/);
    assert.ok(setup.otpauthUrl.startsWith('otpauth://totp/RUAVO%20Admin%3Atotp-admin%40example.com?secret=' + setup.secret));
    assert.equal((await login()).status, 200, 'chave pendente ainda não é exigida no login');

    assert.equal((await req('/admin/2fa/enable', { cookie: session, body: { code: '000000' === totpCode(setup.secret, currentStep()) ? '111111' : '000000' } })).status, 401);
    const enableStep = currentStep();
    const enableAnswer = await req('/admin/2fa/enable', { cookie: session, body: { code: totpCode(setup.secret, enableStep) } });
    assert.equal(enableAnswer.status, 200);
    const { recoveryCodes } = await enableAnswer.json() as { recoveryCodes: string[] };
    assert.equal(recoveryCodes.length, 10);
    assert.equal(new Set(recoveryCodes).size, 10);
    const stored = db.prepare('SELECT code_hash FROM admin_recovery_codes').all() as { code_hash: string }[];
    assert.ok(stored.every(row => !recoveryCodes.some(code => row.code_hash.includes(code.replace('-', '')))), 'códigos guardados só como hash');

    const missing = await login();
    assert.equal(missing.status, 401);
    assert.equal((await missing.json()).code, 'TOTP_REQUIRED');
    assert.equal(missing.headers.get('set-cookie'), null);
    assert.equal((await login({ code: 'abc' })).status, 401);
    // O código usado na ativação não vale de novo; o próximo passo vale uma vez só.
    assert.equal((await login({ code: totpCode(setup.secret, enableStep) })).status, 401);
    const nextCode = totpCode(setup.secret, enableStep + 1);
    const withCode = await login({ code: nextCode });
    assert.equal(withCode.status, 200);
    assert.equal((await withCode.json()).user.role, 'admin');
    assert.equal((await login({ code: nextCode })).status, 401, 'código TOTP não pode ser reaproveitado');

    const recovery = await login({ code: recoveryCodes[0].toLowerCase() });
    assert.equal(recovery.status, 200, 'código de recuperação entra uma vez');
    assert.equal((await login({ code: recoveryCodes[0] })).status, 401, 'e não entra de novo');
    assert.equal((await (await req('/admin/2fa', { cookie: session })).json()).recoveryCodesLeft, 9);

    // Sessão de usuário comum não acessa as rotas.
    assert.equal((await req('/auth/register', { body: { displayName: 'Viajante', email: 'user@example.com', password } })).status, 201);
    const userSession = cookie(await req('/auth/login', { body: { email: 'user@example.com', password } }));
    assert.equal((await req('/admin/2fa', { cookie: userSession })).status, 403);

    server.close(); await start();
    assert.equal((await req('/admin/2fa/disable', { cookie: session, body: { currentPassword: password, code: '123' } })).status, 401);
    assert.equal((await req('/admin/2fa/disable', { cookie: session, body: { currentPassword: password, code: recoveryCodes[1] } })).status, 200);
    assert.equal((await login()).status, 200, 'desativado volta a pedir só a senha');
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM admin_recovery_codes').get() as { n: number }).n, 0);

    // Acesso de emergência pelo backend.
    const again = await (await req('/admin/2fa/setup', { cookie: session, body: { currentPassword: password } })).json() as { secret: string };
    assert.equal((await req('/admin/2fa/enable', { cookie: session, body: { code: totpCode(again.secret, currentStep()) } })).status, 200);
    assert.equal((await login()).status, 401);
    assert.equal(resetAdminTotp(db, 'outro@example.com'), false);
    assert.equal(resetAdminTotp(db, ` ${email.toUpperCase()} `), true);
    assert.equal((await req('/admin/2fa', { cookie: session })).status, 401, 'reset encerra as sessões');
    assert.equal((await login()).status, 200);
  } finally {
    server.close();
    process.env.NODE_ENV = original.NODE_ENV;
    if (original.PUBLIC_ADMIN_URL === undefined) delete process.env.PUBLIC_ADMIN_URL; else process.env.PUBLIC_ADMIN_URL = original.PUBLIC_ADMIN_URL;
  }
});
