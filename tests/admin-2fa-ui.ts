import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { openDatabase } from '../server/db';
import { createApi } from '../server/app';
import { currentStep, totpCode } from '../server/adminTotp';

// Painel admin: ativar login em 2 etapas pelo QR/chave, guardar códigos de recuperação
// e entrar de novo pedindo o código depois da senha.
const shots = process.env.RDV_2FA_SCREENSHOTS || '';
const db = openDatabase(':memory:');
const api = createApi({ db, photoDirectory: fs.mkdtempSync(path.join(os.tmpdir(), 'rdv-2fa-ui-')), requestLimitPerMinute: 1000 });
const server = api.listen(3001, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const vite = await createServer({ server: { host: '127.0.0.1', port: 3000, strictPort: true } });
await vite.listen();
const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH;
const browser = await chromium.launch({ headless: true, executablePath, args: executablePath ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
const email = 'admin-2fa-ui@example.test', password = 'admin-2fa-ui-password';
try {
  const registered = await (await fetch('http://127.0.0.1:3001/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName: 'Admin 2FA', email, password }) })).json() as any;
  db.prepare("UPDATE users SET role='admin' WHERE id=?").run(registered.user.id);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(/^https:\/\//, route => route.abort());
  const signIn = async (code?: string) => {
    await page.goto('http://127.0.0.1:3000/admin');
    await page.getByRole('button', { name: 'Entrar como administrador', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Conta do viajante', exact: true });
    await dialog.getByLabel('E-mail', { exact: true }).fill(email);
    await dialog.getByLabel('Senha', { exact: true }).fill(password);
    await dialog.getByRole('button', { name: 'Entrar', exact: true }).click();
    if (code === undefined) return;
    await dialog.getByRole('alert').getByText('Digite o código de 6 dígitos do seu app autenticador.').waitFor();
    if (shots) await page.screenshot({ path: path.join(shots, '3-login-pede-codigo.png') });
    await dialog.getByLabel('Código de verificação').fill(code);
    await dialog.getByRole('button', { name: 'Entrar', exact: true }).click();
  };
  await signIn();
  await page.getByRole('heading', { name: 'Cadastro de locais', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Configurações' }).first().click();
  const section = page.getByRole('region', { name: 'Login em 2 etapas' });
  await section.getByText('Desativado', { exact: true }).waitFor();
  await section.getByLabel('Senha atual').fill(password);
  await section.getByRole('button', { name: 'Configurar login em 2 etapas' }).click();
  const key = (await section.getByLabel('Chave do autenticador').innerText()).replace(/\s/g, '');
  assert.match(key, /^[A-Z2-7]{32}$/);
  assert.ok(await section.getByRole('img', { name: 'QR code para o app autenticador' }).evaluate(img => (img as HTMLImageElement).naturalWidth > 0));
  await section.scrollIntoViewIfNeeded();
  if (shots) await section.screenshot({ path: path.join(shots, '1-ativar-qr-code.png') });
  const enableStep = currentStep();
  await section.getByLabel(/Digite o código de 6 dígitos/).fill(totpCode(key, enableStep));
  await section.getByRole('button', { name: 'Confirmar e ativar' }).click();
  const codeList = section.getByRole('list', { name: 'Códigos de recuperação' });
  await codeList.waitFor();
  const codes = await codeList.getByRole('listitem').allInnerTexts();
  assert.equal(codes.length, 10);
  if (shots) await section.screenshot({ path: path.join(shots, '2-codigos-de-recuperacao.png') });
  await section.getByRole('button', { name: 'Já guardei os códigos' }).click();
  await section.getByText('Ativo', { exact: true }).waitFor();
  await section.getByText(/Códigos de recuperação disponíveis/).waitFor();

  await page.getByRole('button', { name: 'Sair' }).last().click();
  await signIn(totpCode(key, enableStep + 1));
  await page.getByRole('heading', { name: 'Cadastro de locais', exact: true }).waitFor();
  if (shots) await page.screenshot({ path: path.join(shots, '4-painel-depois-do-codigo.png') });
  assert.deepEqual(errors, []);
  console.log('admin 2FA UI ok');
} finally { await browser.close(); await vite.close(); server.close(); }
