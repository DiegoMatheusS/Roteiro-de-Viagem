import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Express } from 'express';
import { runTransaction } from './database';
import type { FuelDatabase } from './db';
import { ApiError, administrator, asyncRoute, auth, now, user } from './http';

// Login em 2 etapas (TOTP, RFC 6238) para contas de administrador.
// É opcional: só passa a ser exigido depois que o próprio administrador ativa
// e confirma um código do app autenticador. Códigos de recuperação de uso único
// e a variável RDV_ADMIN_2FA_RESET_EMAIL evitam ficar sem acesso ao painel.

const scryptAsync = promisify(scrypt);
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const RECOVERY_CODE_COUNT = 10;
export const TOTP_ISSUER = 'RUAVO Admin';

export function base32Encode(bytes: Uint8Array) {
  let bits = 0, value = 0, output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { output += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(text: string) {
  const clean = text.replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0, value = 0; const out: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error('Chave base32 inválida.');
    value = (value << 5) | index; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export function totpCode(secret: string, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 15;
  const binary = hmac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, '0');
}

export const currentStep = (timeMs = Date.now()) => Math.floor(timeMs / 1000 / STEP_SECONDS);

/** Aceita o passo atual e um vizinho (relógio do celular até 30 s fora). Retorna o passo usado. */
export function matchTotp(secret: string, code: string, timeMs = Date.now(), lastStep = -1) {
  if (!/^\d{6}$/.test(code)) return null;
  const step = currentStep(timeMs);
  for (const candidate of [step, step - 1, step + 1]) {
    if (candidate <= lastStep) continue; // o mesmo código não pode ser reutilizado
    if (timingSafeEqual(Buffer.from(totpCode(secret, candidate)), Buffer.from(code))) return candidate;
  }
  return null;
}

const hashRecovery = (code: string) => createHash('sha256').update(code.replace(/[\s-]/g, '').toUpperCase()).digest('hex');
const newRecoveryCode = () => { const raw = base32Encode(randomBytes(7)).slice(0, 10); return `${raw.slice(0, 5)}-${raw.slice(5)}`; };

export const otpauthUri = (email: string, secret: string) =>
  `otpauth://totp/${encodeURIComponent(`${TOTP_ISSUER}:${email}`)}?secret=${secret}&issuer=${encodeURIComponent(TOTP_ISSUER)}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;

export function initializeAdminTotp(db: FuelDatabase) {
  const present = new Set((db.prepare('PRAGMA table_info(users)').all() as any[]).map(row => row.name));
  for (const [name, declaration] of Object.entries({ totp_secret: 'TEXT', totp_pending_secret: 'TEXT', totp_enabled_at: 'TEXT', totp_last_step: 'INTEGER' }))
    if (!present.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${declaration}`);
  db.exec(`CREATE TABLE IF NOT EXISTS admin_recovery_codes (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL, used_at TEXT, PRIMARY KEY(user_id, code_hash));`);
}

/** Acesso de emergência: desliga o 2FA de um administrador pelo e-mail (variável privada do backend). */
export function resetAdminTotp(db: FuelDatabase, rawEmail: string | undefined) {
  const email = rawEmail?.trim().toLowerCase();
  if (!email) return false;
  return runTransaction(db, () => {
    const account = db.prepare("SELECT id FROM users WHERE email=? AND role='admin' AND totp_enabled_at IS NOT NULL").get(email) as { id: string } | undefined;
    if (!account) return false;
    db.prepare('UPDATE users SET totp_secret=NULL,totp_pending_secret=NULL,totp_enabled_at=NULL,totp_last_step=NULL WHERE id=?').run(account.id);
    db.prepare('DELETE FROM admin_recovery_codes WHERE user_id=?').run(account.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(account.id);
    console.warn('RUAVO: login em 2 etapas desativado por RDV_ADMIN_2FA_RESET_EMAIL. Remova essa variável agora.');
    return true;
  });
}

type TotpAccount = { id: string; role: string; totp_secret: string | null; totp_enabled_at: string | null; totp_last_step: number | null };

/**
 * Confere o segundo fator de uma conta admin com 2FA ativo. Aceita código TOTP
 * ou código de recuperação (que é consumido). Retorna false se o código estiver errado.
 */
export function consumeSecondFactor(db: FuelDatabase, account: TotpAccount, rawCode: unknown, timeMs = Date.now()) {
  const code = typeof rawCode === 'string' ? rawCode.trim() : '';
  if (!account.totp_secret || !code || code.length > 20) return false;
  const digits = code.replace(/\s/g, '');
  if (/^\d{6}$/.test(digits)) {
    const step = matchTotp(account.totp_secret, digits, timeMs, account.totp_last_step ?? -1);
    if (step === null) return false;
    // Grava o passo usado só se ainda for maior, para dois logins simultâneos não aceitarem o mesmo código.
    return db.prepare('UPDATE users SET totp_last_step=? WHERE id=? AND (totp_last_step IS NULL OR totp_last_step<?)').run(step, account.id, step).changes === 1;
  }
  return db.prepare('UPDATE admin_recovery_codes SET used_at=? WHERE user_id=? AND code_hash=? AND used_at IS NULL')
    .run(now(), account.id, hashRecovery(code)).changes === 1;
}

export const needsSecondFactor = (account: { role?: string; totp_enabled_at?: string | null } | undefined) =>
  !!account && account.role === 'admin' && !!account.totp_enabled_at;

async function checkPassword(passwordHash: string, password: unknown) {
  if (typeof password !== 'string' || password.length < 1 || password.length > 128) return false;
  const [salt, expected] = passwordHash.split(':');
  if (!/^[a-f0-9]{32}$/.test(salt || '') || !/^[a-f0-9]{128}$/.test(expected || '')) return false;
  const actual = await scryptAsync(password, salt, 64) as Buffer;
  return timingSafeEqual(actual, Buffer.from(expected, 'hex'));
}

type Limit = (key: string, max: number, windowMs: number) => void;

export function registerAdminTotpRoutes(app: Express, { db, limit }: { db: FuelDatabase; limit: Limit }) {
  const account = (id: string) => db.prepare("SELECT id,email,role,password_hash,totp_secret,totp_pending_secret,totp_enabled_at,totp_last_step FROM users WHERE id=? AND role='admin' AND blocked_at IS NULL AND deleted_at IS NULL").get(id) as
    (TotpAccount & { email: string; password_hash: string; totp_pending_secret: string | null }) | undefined;
  const mine = (res: any) => { const found = account(user(res).id); if (!found) throw new ApiError('Acesso exclusivo do administrador.', 403); return found; };
  const recoveryLeft = (id: string) => (db.prepare('SELECT COUNT(*) AS n FROM admin_recovery_codes WHERE user_id=? AND used_at IS NULL').get(id) as { n: number }).n;

  app.get('/api/admin/2fa', auth, administrator, (_req, res) => {
    const found = mine(res);
    res.json({ enabled: !!found.totp_enabled_at, enabledAt: found.totp_enabled_at, recoveryCodesLeft: found.totp_enabled_at ? recoveryLeft(found.id) : 0 });
  });

  // Passo 1: senha atual -> nova chave pendente (ainda não exigida no login).
  app.post('/api/admin/2fa/setup', auth, administrator, asyncRoute(async (req, res) => {
    limit(`totp-setup:${user(res).id}`, 10, 60 * 60000);
    const found = mine(res);
    if (found.totp_enabled_at) throw new ApiError('O login em 2 etapas já está ativo. Desative antes de trocar de celular.', 409);
    if (!await checkPassword(found.password_hash, req.body?.currentPassword)) throw new ApiError('Senha atual incorreta.', 401);
    const secret = base32Encode(randomBytes(20));
    db.prepare('UPDATE users SET totp_pending_secret=? WHERE id=?').run(secret, found.id);
    res.json({ secret, otpauthUrl: otpauthUri(found.email, secret), issuer: TOTP_ISSUER, account: found.email });
  }));

  // Passo 2: código do app confirma que a chave foi salva; só então o 2FA passa a valer.
  app.post('/api/admin/2fa/enable', auth, administrator, asyncRoute(async (req, res) => {
    limit(`totp-enable:${user(res).id}`, 10, 15 * 60000);
    const found = mine(res);
    if (found.totp_enabled_at) throw new ApiError('O login em 2 etapas já está ativo.', 409);
    if (!found.totp_pending_secret) throw new ApiError('Comece a configuração novamente.', 409);
    const step = matchTotp(found.totp_pending_secret, String(req.body?.code || '').replace(/\s/g, ''));
    if (step === null) throw new ApiError('Código incorreto. Confira a hora do celular e digite o código atual do app.', 401);
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    runTransaction(db, () => {
      const update = db.prepare('UPDATE users SET totp_secret=totp_pending_secret,totp_pending_secret=NULL,totp_enabled_at=?,totp_last_step=? WHERE id=? AND totp_pending_secret=? AND totp_enabled_at IS NULL')
        .run(now(), step, found.id, found.totp_pending_secret);
      if (update.changes !== 1) throw new ApiError('Configuração alterada em outra sessão. Comece novamente.', 409);
      db.prepare('DELETE FROM admin_recovery_codes WHERE user_id=?').run(found.id);
      const insert = db.prepare('INSERT INTO admin_recovery_codes(user_id,code_hash) VALUES(?,?)');
      for (const code of codes) insert.run(found.id, hashRecovery(code));
    });
    res.json({ ok: true, recoveryCodes: codes });
  }));

  // Desativar exige senha + código atual (ou de recuperação).
  app.post('/api/admin/2fa/disable', auth, administrator, asyncRoute(async (req, res) => {
    limit(`totp-disable:${user(res).id}`, 10, 60 * 60000);
    const found = mine(res);
    if (!found.totp_enabled_at) return res.json({ ok: true });
    if (!await checkPassword(found.password_hash, req.body?.currentPassword)) throw new ApiError('Senha atual incorreta.', 401);
    if (!consumeSecondFactor(db, found, req.body?.code)) throw new ApiError('Código de verificação incorreto.', 401);
    runTransaction(db, () => {
      db.prepare('UPDATE users SET totp_secret=NULL,totp_pending_secret=NULL,totp_enabled_at=NULL,totp_last_step=NULL WHERE id=?').run(found.id);
      db.prepare('DELETE FROM admin_recovery_codes WHERE user_id=?').run(found.id);
    });
    res.json({ ok: true });
  }));

  // Gera novos códigos de recuperação (os antigos deixam de valer).
  app.post('/api/admin/2fa/recovery-codes', auth, administrator, asyncRoute(async (req, res) => {
    limit(`totp-recovery:${user(res).id}`, 5, 60 * 60000);
    const found = mine(res);
    if (!found.totp_enabled_at) throw new ApiError('Ative o login em 2 etapas primeiro.', 409);
    if (!await checkPassword(found.password_hash, req.body?.currentPassword)) throw new ApiError('Senha atual incorreta.', 401);
    if (!consumeSecondFactor(db, found, req.body?.code)) throw new ApiError('Código de verificação incorreto.', 401);
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    runTransaction(db, () => {
      db.prepare('DELETE FROM admin_recovery_codes WHERE user_id=?').run(found.id);
      const insert = db.prepare('INSERT INTO admin_recovery_codes(user_id,code_hash) VALUES(?,?)');
      for (const code of codes) insert.run(found.id, hashRecovery(code));
    });
    res.json({ ok: true, recoveryCodes: codes });
  }));
}
