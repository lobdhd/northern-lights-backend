#!/usr/bin/env node
/**
 * Northern Lights: один запуск функциональных и ограниченных нагрузочных тестов.
 * Не содержит учётных данных. Запись в реальную базу запрещена.
 * Требуется Node.js >= 20.
 */
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  clearRoleSession,
  loginAndSaveRoleSession,
  refreshRoleSession,
} from "./test-auth-sessions.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const baseURL = (process.env.NL_TEST_BASE_URL ?? "http://127.0.0.1:4001")
  .replace(/\/+$/, "");
const loginURL = `${baseURL}/api/v1/auth/login`;
const healthURL = `${baseURL}/api/v1/auth/registration-options`;
const secretDir = path.join(os.homedir(), ".config", "northern-lights-tests");
const secretFile = path.join(secretDir, "admin-password");
const reportDir = path.join(root, "tests", "reports");

let startedBackend = null;

function npmCommand() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

function readHidden(label) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
    throw new Error("Для ввода кода нужен интерактивный терминал.");
  }

  return new Promise((resolve, reject) => {
    const input = process.stdin;
    const output = process.stdout;
    const previousRaw = Boolean(input.isRaw);
    let value = "";
    let finished = false;

    const finish = (error = null) => {
      if (finished) return;
      finished = true;
      input.off("data", onData);
      input.setRawMode(previousRaw);
      input.pause();
      output.write("\n");
      if (error) reject(error);
      else resolve(value);
    };

    const onData = (chunk) => {
      for (const char of String(chunk)) {
        if (char === "\r" || char === "\n") return finish();
        if (char === "\u0003") return finish(new Error("Ввод отменён"));
        if (char === "\u007f" || char === "\b") {
          value = value.slice(0, -1);
        } else if (char >= " " && char !== "\u007f") {
          value += char;
        }
      }
    };

    input.setEncoding("utf8");
    input.setRawMode(true);
    input.on("data", onData);
    input.resume();
    output.write(label);
  });
}

async function getPassword() {
  await mkdir(secretDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(secretDir, 0o700);

  try {
    const info = await lstat(secretFile);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new Error("Файл пароля должен быть обычным файлом, не ссылкой.");
    }
    if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
      throw new Error(`Небезопасные права файла. Выполни chmod 600 ${secretFile}`);
    }
    const password = (await readFile(secretFile, "utf8")).replace(/\r?\n$/, "");
    if (!password) throw new Error("Сохранённый пароль пустой.");
    return password;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  console.log("Первый запуск: сохрани пароль ADMIN локально (ввод скрыт).");
  const password = await readHidden("Пароль ADMIN (один раз): ");
  if (!password) throw new Error("Пароль пустой.");
  const handle = await open(
    secretFile,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    0o600,
  );
  try {
    await handle.writeFile(password, "utf8");
  } finally {
    await handle.close();
  }
  console.log(`Пароль сохранён с правами 600: ${secretFile}`);
  return password;
}

async function checkBackend() {
  try {
    const response = await fetch(healthURL, {
      signal: AbortSignal.timeout(2500),
    });
    return { reachable: true, healthy: response.ok, status: response.status };
  } catch {
    return { reachable: false, healthy: false };
  }
}

async function startBackendIfNeeded() {
  const initial = await checkBackend();
  if (initial.healthy) {
    console.log(`API работает: ${baseURL}`);
    return;
  }
  if (initial.reachable) {
    throw new Error(`API ответил HTTP ${initial.status}; сначала исправь сервер.`);
  }
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost):4001$/.test(baseURL)) {
    throw new Error(`API недоступен: ${baseURL}. Автозапуск разрешён только для localhost:4001.`);
  }

  await mkdir(reportDir, { recursive: true });
  const logPath = path.join(reportDir, "auto-backend.log");
  const log = await open(logPath, "a");
  console.log("Порт 4001 не отвечает. Автоматически запускаю npm run dev...");

  try {
    startedBackend = spawn(npmCommand(), ["run", "dev"], {
      cwd: root,
      detached: process.platform !== "win32",
      stdio: ["ignore", log.fd, log.fd],
      env: { ...process.env, PORT: "4001" },
    });
    startedBackend.on("error", () => {});
  } finally {
    await log.close();
  }

  for (let attempt = 0; attempt < 50; attempt++) {
    if ((await checkBackend()).healthy) {
      console.log("API запущен.");
      return;
    }
    if (startedBackend.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  throw new Error(`Backend не поднялся. Проверь лог: ${logPath}`);
}

function stopBackend() {
  if (!startedBackend?.pid) return;
  try {
    if (process.platform !== "win32") {
      process.kill(-startedBackend.pid, "SIGTERM");
    } else {
      startedBackend.kill("SIGTERM");
    }
  } catch {
    // Процесс мог уже завершиться.
  }
  startedBackend = null;
}

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      env,
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      resolve(code === 0 && signal === null);
    });
  });
}

async function adminAccessToken() {
  if (process.env.NL_TEST_ADMIN_TOKEN?.trim()) {
    console.log("ADMIN JWT взят из NL_TEST_ADMIN_TOKEN (проверяй срок его действия).");
    return process.env.NL_TEST_ADMIN_TOKEN.trim();
  }

  const cached = await refreshRoleSession("admin", baseURL);
  if (cached) {
    console.log("ADMIN авторизован через сохранённую refresh-сессию; MFA не требуется.");
    return cached;
  }

  const password = await getPassword();
  const otp = await readHidden("Текущий 6-значный код Google Authenticator: ");
  if (!/^\d{6}$/.test(otp)) throw new Error("Нужен 6-значный код TOTP.");
  const token = await loginAndSaveRoleSession(
    "admin", baseURL, "admin", password, otp,
  );
  console.log("ADMIN авторизован; refresh-cookie сохранён локально для следующих запусков.");
  return token;
}

async function optionalRoleToken(role, name) {
  const override = process.env[name]?.trim();
  if (override) return override;
  const token = await refreshRoleSession(role, baseURL);
  if (token) {
    console.log(`${role.toUpperCase()}: токен получен через сохранённую сессию.`);
    return token;
  }
  console.log(`Нет сессии ${role}. Для включения проверок: ` +
    `node scripts/test-auth-sessions.mjs login ${role}`);
  return "";
}

function validateWriteTarget() {
  if (!process.argv.includes("--writes")) return false;
  const url = new URL(baseURL);
  if (url.protocol !== "http:" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.port !== "4011") {
    throw new Error("--writes разрешён только для http://127.0.0.1:4011.");
  }
  if (process.env.NL_TEST_ISOLATED_DB_CONFIRMED !== "YES_I_CHECKED_DATABASE_URL") {
    throw new Error(
      "Режим записи требует NL_TEST_ISOLATED_DB_CONFIRMED=YES_I_CHECKED_DATABASE_URL. " +
      "Сначала лично убедись, что процесс :4011 работает с ОТДЕЛЬНОЙ тестовой MySQL. " +
      "Проверка порта сама по себе изоляцию не гарантирует.",
    );
  }
  return true;
}

async function main() {
  if (process.argv.includes("--reset-password") ||
      process.argv.includes("--forget-password")) {
    await rm(secretFile, { force: true });
    console.log("Локально сохранённый пароль ADMIN удалён. Сохранённая refresh-сессия не затронута.");
    return;
  }
  if (process.argv.includes("--logout")) {
    await clearRoleSession("admin", baseURL);
    console.log("Локальная refresh-сессия ADMIN удалена.");
    return;
  }

  process.chdir(root);
  const writesEnabled = validateWriteTarget();
  await startBackendIfNeeded();
  const adminToken = await adminAccessToken();
  const studentToken = await optionalRoleToken("student", "NL_TEST_STUDENT_TOKEN");
  const psychologistToken = await optionalRoleToken("psychologist", "NL_TEST_PSYCHOLOGIST_TOKEN");
  console.log("ADMIN готов. Запускаю проверки...");

  const env = {
    ...process.env,
    NL_TEST_BASE_URL: baseURL,
    AUTH_TEST_BASE_URL: baseURL,
    NL_TEST_ADMIN_TOKEN: adminToken,
    NL_TEST_STUDENT_TOKEN: studentToken,
    NL_TEST_PSYCHOLOGIST_TOKEN: psychologistToken,
    NL_TEST_ALLOW_WRITES: writesEnabled ? "ISOLATED_DB_ONLY" : "",
    AUTH_TEST_ALLOW_WRITES: writesEnabled ? "TEST_DATABASE_ONLY" : "",
  };
  const marker = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
  const tests = [
    ["Функциональные тесты Vitest", ["run", "test:api"]],
  ];
  if (!process.argv.includes("--no-load")) {
    tests.push(
      ["Нагрузка: публичный API", [
        "run", "test:load", "--", "--scenario", "public", "--phases", "2x8,5x8,10x8",
        "--label", `defense-public-${marker}`,
      ]],
      ["Нагрузка: ADMIN API", [
        "run", "test:load", "--", "--scenario", "admin", "--phases", "2x8,5x8,10x8",
        "--label", `defense-admin-${marker}`,
      ]],
    );
  }

  const outcomes = [];
  for (const [title, args] of tests) {
    console.log(`\n========== ${title} ==========`);
    const ok = await run(npmCommand(), args, env);
    outcomes.push({ title, ok });
  }

  console.log("\n========== РЕЗУЛЬТАТ ==========");
  for (const item of outcomes) {
    console.log(`${item.ok ? "PASS" : "FAIL"} — ${item.title}`);
  }
  console.log(`Отчёты нагрузки: ${reportDir}`);
  if (writesEnabled) console.log("Режим записи: включён на изолированном стенде (подтверждён оператором).");
  if (outcomes.some((item) => !item.ok)) process.exitCode = 1;
}

process.on("exit", stopBackend);
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));

main()
  .catch((error) => {
    console.error(`Ошибка: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(stopBackend);
