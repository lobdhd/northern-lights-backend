#!/usr/bin/env node
/**
 * Northern Lights: кеш refresh-cookie для тестовых ролей.
 * Сохраняется только cookie, НЕ пароль и НЕ TOTP. Файлы 0600, папка 0700.
 * Не отправляйте эти файлы другим людям: refresh-cookie = действующая сессия.
 */
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const roles = new Map([
  ["admin", "ADMIN"],
  ["student", "STUDENT"],
  ["psychologist", "PSYCHOLOGIST"],
]);
const secretDir = path.join(os.homedir(), ".config", "northern-lights-tests");
const sessionDir = path.join(secretDir, "sessions");

function checkRole(role) {
  if (!roles.has(role)) {
    throw new Error("Роль: admin, student или psychologist.");
  }
}

function normalizeBaseURL(input) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Неподдерживаемый протокол API.');
  }
  return url.origin;
}

export function sessionPath(role, targetBaseURL) {
  checkRole(role);
  const hash = createHash('sha256')
    .update(normalizeBaseURL(targetBaseURL))
    .digest('hex')
    .slice(0, 16);
  return path.join(sessionDir, `${role}-${hash}.json`);
}

async function ensureDirectory() {
  await mkdir(secretDir, { recursive: true, mode: 0o700 });
  await mkdir(sessionDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    await chmod(secretDir, 0o700);
    await chmod(sessionDir, 0o700);
  }
}

async function loadJson(file) {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`Небезопасный файл сессии: ${file}`);
    }
    if (process.platform !== 'win32' && (stat.mode & 0o077)) {
      throw new Error(`Небезопасные права файла: chmod 600 '${file}'`);
    }
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

async function atomicSave(file, data) {
  await ensureDirectory();
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const handle = await open(
      tmp,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      0o600,
    );
    try {
      await handle.writeFile(JSON.stringify(data, null, 2) + '\n', 'utf8');
    } finally {
      await handle.close();
    }
    if (process.platform !== 'win32') await chmod(tmp, 0o600);
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

function extractRefreshCookie(headers) {
  const all = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie')].filter(Boolean);
  for (const header of all) {
    // Cookie не логируем. Для HTTP fetch сохраняем только пару name=value.
    const match = header.match(/(?:^|,\s*)(nl_refresh|__Secure-nl_refresh)=([^;\s,]+)/);
    if (match && match[2] && match[2] !== '') {
      return `${match[1]}=${match[2]}`;
    }
  }
  return null;
}

async function callAuth(url, options) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(15_000),
  });
  const json = await response.json().catch(() => ({}));
  return { response, json };
}

/** Возвращает новый access JWT и сохраняет ротированный refresh-cookie. */
export async function refreshRoleSession(role, targetBaseURL) {
  const baseURL = normalizeBaseURL(targetBaseURL);
  const file = sessionPath(role, baseURL);
  const cached = await loadJson(file);
  if (!cached) return null;
  if (cached.baseURL !== baseURL || cached.role !== role || !cached.cookie) {
    throw new Error(`Повреждён файл тестовой сессии ${role}.`);
  }

  const { response, json } = await callAuth(`${baseURL}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { Accept: 'application/json', Cookie: cached.cookie },
  });
  if (response.status === 401 || response.status === 403) {
    await rm(file, { force: true });
    return null;
  }
  if (!response.ok || json.success !== true ||
      typeof json?.data?.accessToken !== 'string') {
    throw new Error(`Не удалось продлить сессию ${role}: HTTP ${response.status}, ` +
      `${json?.error?.code ?? 'UNKNOWN'}.`);
  }
  const rotated = extractRefreshCookie(response.headers);
  if (!rotated) {
    throw new Error(`API выдал access JWT, но не обновил refresh-cookie ${role}. ` +
      'Проверьте реализацию /auth/refresh, старый cookie не заменён.');
  }
  await atomicSave(file, { ...cached, cookie: rotated, updatedAt: new Date().toISOString() });
  return json.data.accessToken;
}

/** Выполняет обычный login и сохраняет только refresh-cookie локально. */
export async function loginAndSaveRoleSession(role, targetBaseURL, username, password, otp) {
  checkRole(role);
  const baseURL = normalizeBaseURL(targetBaseURL);
  const body = { username, password };
  if (otp) body.otp = otp;
  const { response, json } = await callAuth(`${baseURL}/api/v1/auth/login`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok || json.success !== true ||
      typeof json?.data?.accessToken !== 'string') {
    throw new Error(`Ошибка входа ${role}: HTTP ${response.status}, ` +
      `${json?.error?.code ?? 'UNKNOWN'}.`);
  }
  if (json?.data?.user?.role !== roles.get(role)) {
    throw new Error(`Ожидалась роль ${roles.get(role)}; вход под другой ролью отклонён.`);
  }
  const cookie = extractRefreshCookie(response.headers);
  if (!cookie) {
    throw new Error('Сервер не вернул HttpOnly refresh-cookie. ' +
      'Без него повторные запуски без MFA невозможны.');
  }
  await atomicSave(sessionPath(role, baseURL), {
    baseURL, role, username, cookie, updatedAt: new Date().toISOString(),
  });
  return json.data.accessToken;
}

export async function clearRoleSession(role, targetBaseURL) {
  await rm(sessionPath(role, targetBaseURL), { force: true });
}

export function readTerminalInput(label, { hidden = false } = {}) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    throw new Error('Для регистрации тестовой сессии нужен интерактивный терминал.');
  }
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    const out = process.stdout;
    const wasRaw = Boolean(input.isRaw);
    let text = '';
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      input.off('data', onData);
      input.setRawMode(wasRaw);
      input.pause();
      out.write('\n');
      if (err) reject(err);
      else resolve(text);
    };
    const onData = (chunk) => {
      for (const c of String(chunk)) {
        if (c === '\r' || c === '\n') return finish(null);
        if (c === '\u0003') return finish(new Error('Ввод отменён.'));
        if (c === '\u007f' || c === '\b') {
          if (text.length) {
            text = text.slice(0, -1);
            if (!hidden) out.write('\b \b');
          }
        } else if (c >= ' ') {
          text += c;
          if (!hidden) out.write(c);
        }
      }
    };
    input.setEncoding('utf8');
    input.setRawMode(true);
    input.on('data', onData);
    input.resume();
    out.write(label);
  });
}

async function cli() {
  const [action, role] = process.argv.slice(2);
  const baseURL = normalizeBaseURL(process.env.NL_TEST_BASE_URL ?? 'http://127.0.0.1:4001');
  if (!['login', 'status', 'logout'].includes(action)) {
    throw new Error('Использование: node scripts/test-auth-sessions.mjs ' +
      'login|status|logout admin|student|psychologist');
  }
  checkRole(role);
  const file = sessionPath(role, baseURL);
  if (action === 'status') {
    const value = await loadJson(file);
    console.log(value ? `Сессия ${role} сохранена для ${baseURL}. ` +
      'Актуальность проверяется через refresh при следующем запуске.' :
      `Сессия ${role} не сохранена для ${baseURL}.`);
    return;
  }
  if (action === 'logout') {
    await clearRoleSession(role, baseURL);
    console.log(`Локальный файл сессии ${role} удалён.`);
    return;
  }
  const username = role === 'admin' ? 'admin' :
    await readTerminalInput(`Логин тестовой роли ${role}: `);
  const password = await readTerminalInput(`Пароль ${role} (ввод скрыт): `,
    { hidden: true });
  const otp = role === 'student' ? undefined :
    await readTerminalInput(`Код Google Authenticator ${role}: `,
      { hidden: true });
  if ((role !== 'student') && !/^\d{6}$/.test(otp)) {
    throw new Error('Нужен 6-значный TOTP.');
  }
  await loginAndSaveRoleSession(role, baseURL, username, password, otp);
  console.log(`Сессия роли ${role} сохранена локально (0600). ` +
    'Пароль и MFA не записывались.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  cli().catch((err) => {
    console.error(`Ошибка: ${err.message}`);
    process.exitCode = 1;
  });
}
