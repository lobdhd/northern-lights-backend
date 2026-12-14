#!/usr/bin/env node
/** Одноразовое исправление ошибочного порта в guard только CRUD-теста Auth. */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'tests/functional/auth.api.test.ts');
const source = await readFile(file, 'utf8');
const pattern = /function safeWriteTarget\(\): void \{[\s\S]*?\n\}/;
const oldGuard = source.match(pattern)?.[0];
if (!oldGuard) throw new Error('Не найден safeWriteTarget в auth.api.test.ts. Файл не изменён.');
if (oldGuard.includes('url.port !== "4011"')) {
  console.log('Auth write guard уже использует отдельный порт 4011.');
  process.exit(0);
}
if (!oldGuard.includes('url.port !== "4001"')) {
  throw new Error('Неожиданный guard; автоматическая замена отменена.');
}
const updatedGuard = oldGuard
  .replace('url.port !== "4001"', 'url.port !== "4011"')
  .replace('http://127.0.0.1:4001', 'http://127.0.0.1:4011')
  .replace('Запись разрешена только в локальный API',
    'Запись разрешена только в локальный тестовый API');
const backup = `${file}.backup-${Date.now()}`;
await writeFile(backup, source, { flag: 'wx', mode: 0o600 });
await writeFile(file, source.replace(oldGuard, updatedGuard));
console.log('Auth write guard исправлен: запись только на localhost:4011.');
console.log(`Резервная копия: ${backup}`);
