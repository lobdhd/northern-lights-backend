#!/usr/bin/env node
/** Сравнение двух JSON-отчётов нагрузочного теста Northern Lights. */
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

function fmt(value, suffix = "") {
  return value === null || value === undefined ? "—" : `${value}${suffix}`;
}

function improvement(before, after, lowerIsBetter) {
  if (before === null || before === undefined || after === null || after === undefined || before === 0) {
    return "—";
  }
  const change = (lowerIsBetter ? before - after : after - before) / before * 100;
  const sign = change > 0 ? "+" : "";
  return `${sign}${change.toFixed(2)}%`;
}

function equalJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function main() {
  const [beforePath, afterPath, outputPath = "tests/reports/comparison.md"] = process.argv.slice(2);
  if (!beforePath || !afterPath) {
    throw new Error("Запуск: node tests/performance/compare-results.mjs tests/reports/load-before.json tests/reports/load-after.json");
  }
  const before = JSON.parse(await readFile(resolve(beforePath), "utf8"));
  const after = JSON.parse(await readFile(resolve(afterPath), "utf8"));

  if (before.tool !== "northern-lights-load-test/v1" || after.tool !== before.tool) {
    throw new Error("Неверные отчёты: ожидаются файлы load-test.mjs.");
  }
  for (const key of ["scenario", "phases", "paths", "warmupSeconds", "timeoutMs", "rpsLimit"]) {
    if (!equalJson(before.config[key], after.config[key])) {
      throw new Error(`Нельзя сравнивать: параметр '${key}' отличается. Повтори тест с одинаковой конфигурацией.`);
    }
  }
  if (before.interrupted || after.interrupted) {
    throw new Error("Нельзя сравнивать прерванные тесты.");
  }
  if (before.phases.length !== after.phases.length || before.phases.length !== before.config.phases.length) {
    throw new Error("Количество измеренных фаз различается.");
  }

  const rows = [
    "# Northern Lights — сравнение производительности до и после рефакторинга",
    "",
    `До: ${before.createdAt} (${before.config.label})`,
    `После: ${after.createdAt} (${after.config.label})`,
    `Сценарий: ${before.config.scenario}; фазы: ${before.config.phases.map((p) => `${p.concurrency}x${p.durationSeconds}`).join(", ")}`,
    `Лимит RPS: ${before.config.rpsLimit || "без лимита"}. При установленном лимите RPS не является пределом производительности сервера.`,
    "",
    "> Положительное изменение (%) означает улучшение: рост RPS либо снижение задержек/памяти.",
    "",
    "| Клиентов | RPS до | RPS после | Изменение RPS | P95 до, мс | P95 после, мс | Изменение P95 | Ошибки до/после |",
    "|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];

  for (let i = 0; i < before.phases.length; i++) {
    const b = before.phases[i];
    const a = after.phases[i];
    if (b.concurrency !== a.concurrency || b.intendedSeconds !== a.intendedSeconds) {
      throw new Error(`Параметры фазы ${i + 1} различаются.`);
    }
    rows.push(`| ${b.concurrency} | ${b.rps} | ${a.rps} | ${improvement(b.rps, a.rps, false)} | ${fmt(b.p95Ms)} | ${fmt(a.p95Ms)} | ${improvement(b.p95Ms, a.p95Ms, true)} | ${b.errors}/${a.errors} |`);
  }

  rows.push("", "## Память бэкенда (если указан PID)", "");
  rows.push("| Клиентов | Max RSS до, МБ | Max RSS после, МБ | Изменение |", "|---:|---:|---:|---:|");
  for (let i = 0; i < before.phases.length; i++) {
    const b = before.phases[i];
    const a = after.phases[i];
    rows.push(`| ${b.concurrency} | ${fmt(b.rss?.maxMb)} | ${fmt(a.rss?.maxMb)} | ${improvement(b.rss?.maxMb, a.rss?.maxMb, true)} |`);
  }
  rows.push("", "## Условия корректности сравнения", "",
    "- Одинаковая база данных (объём, индексы, характер записей), версия Node, железо и настройки сервера.",
    "- Одинаковые маршруты, этапы, число параллельных запросов, прогрев и таймауты.",
    "- Желательно по три повторения каждого набора и анализ медианы измерений.",
    "- При ошибках/таймаутах нельзя оценивать улучшение только по RPS.",
    "- Рефакторинг структуры кода сам по себе не гарантирует прирост производительности.",
    "");

  const destination = resolve(outputPath);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, rows.join("\n"), { mode: 0o600 });
  console.log(rows.slice(0, 15).join("\n"));
  console.log(`\nПолный отчёт: ${destination}`);
}

main().catch((error) => {
  console.error(`Ошибка сравнения: ${error.message}`);
  process.exitCode = 2;
});
