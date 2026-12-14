#!/usr/bin/env node
/**
 * Northern Lights — безопасный тест нагрузки HTTP API.
 * Требуется Node.js 20+; внешние npm-пакеты не нужны.
 * Только GET-запросы. Данные и учётные записи не меняются.
 */
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { cpus, hostname, platform, release, totalmem } from "node:os";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";

const DEFAULT_BASE_URL = "http://127.0.0.1:4001";
const PUBLIC_PATHS = [
  "/api/v1/auth/registration-options",
  "/api/v1/categories/available",
];
const ADMIN_PATHS = [
  "/api/v1/users?page=1&limit=20",
  "/api/v1/students?page=1&limit=20",
  "/api/v1/specialties?page=1&limit=20",
  "/api/v1/groups?page=1&limit=20",
  "/api/v1/psychologists?page=1&limit=20",
  "/api/v1/categories?page=1&limit=20",
  "/api/v1/tickets/admin?page=1&limit=20",
];

function fail(message) {
  throw new Error(message);
}

function parseArguments(argv) {
  const values = {};
  const flags = new Set(["allow-high-load", "allow-remote"]);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      return { help: true };
    }
    if (!arg.startsWith("--")) fail(`Неизвестный аргумент: ${arg}`);
    const name = arg.slice(2);
    if (flags.has(name)) {
      values[name] = true;
      continue;
    }
    if (![
      "url", "scenario", "phases", "warmup", "timeout", "pid", "output", "label", "rps",
    ].includes(name)) {
      fail(`Неизвестный параметр: ${arg}`);
    }
    const next = argv[++i];
    if (!next || next.startsWith("--")) fail(`Нужно значение после ${arg}`);
    values[name] = next;
  }
  return values;
}

function parsePhases(value, allowHighLoad) {
  const phases = value.split(",").map((item) => {
    const match = /^(\d+)x(\d+)$/.exec(item.trim());
    if (!match) fail(`Неверный формат фазы: ${item}. Пример: 2x8,5x8,10x8`);
    const concurrency = Number(match[1]);
    const durationSeconds = Number(match[2]);
    const maxConcurrency = allowHighLoad ? 200 : 20;
    const maxSeconds = allowHighLoad ? 180 : 30;
    if (concurrency < 1 || concurrency > maxConcurrency) {
      fail(`Конкурентность ${concurrency} недопустима (максимум ${maxConcurrency}).`);
    }
    if (durationSeconds < 2 || durationSeconds > maxSeconds) {
      fail(`Длительность ${durationSeconds} с недопустима (от 2 до ${maxSeconds}).`);
    }
    return { concurrency, durationSeconds };
  });
  if (!phases.length || phases.length > 10) fail("Должно быть от 1 до 10 фаз.");
  return phases;
}

function parseConfig(argv) {
  const args = parseArguments(argv);
  if (args.help) return args;
  const baseUrl = (args.url ?? process.env.NL_TEST_BASE_URL ?? DEFAULT_BASE_URL)
    .replace(/\/+$/, "");
  const url = new URL(baseUrl);
  if (!["http:", "https:"].includes(url.protocol)) fail("Разрешены только http:// и https://");
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    fail("В --url укажи только адрес сервера и порт, без путей, паролей и параметров.");
  }
  const allowedHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
  if (!allowedHosts.has(url.hostname) && !args["allow-remote"]) {
    fail("Внешний хост заблокирован. Для СОБСТВЕННОГО тестового сервера укажи --allow-remote.");
  }

  const scenario = args.scenario ?? "public";
  if (!["public", "admin", "mixed"].includes(scenario)) {
    fail("Сценарий: public, admin или mixed.");
  }
  const token = process.env.NL_TEST_ADMIN_TOKEN?.trim() ?? "";
  if (scenario !== "public" && !token) {
    fail("Для admin/mixed нужен NL_TEST_ADMIN_TOKEN. Получи JWT тестового администратора.");
  }
  const phases = parsePhases(args.phases ?? "2x8,5x8,10x8", Boolean(args["allow-high-load"]));
  const warmupSeconds = Number(args.warmup ?? "2");
  const timeoutMs = Number(args.timeout ?? "10000");
  const pid = args.pid === undefined ? null : Number(args.pid);
  const rpsLimit = Number(args.rps ?? "25");
  if (!Number.isInteger(rpsLimit) || rpsLimit < 0 || rpsLimit > 5000) {
    fail("--rps должен быть целым числом от 0 до 5000.");
  }
  if ((rpsLimit === 0 || rpsLimit > 100) && !args["allow-high-load"]) {
    fail("Для неограниченного RPS или более 100 RPS укажи --allow-high-load (только тестовый сервер).");
  }
  if (!Number.isInteger(warmupSeconds) || warmupSeconds < 0 || warmupSeconds > 30) {
    fail("--warmup должен быть целым числом от 0 до 30 секунд.");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
    fail("--timeout должен быть от 1000 до 60000 мс.");
  }
  if (pid !== null && (!Number.isInteger(pid) || pid <= 1)) {
    fail("--pid должен содержать PID процесса backend.");
  }
  const label = args.label ?? "baseline";
  if (!/^[a-zA-Z0-9_.-]{1,60}$/.test(label)) {
    fail("--label: до 60 символов, латиница, цифры, точка, дефис, подчёркивание.");
  }
  return {
    baseUrl, scenario, token, phases, warmupSeconds, timeoutMs, pid, label, rpsLimit,
    output: args.output ?? `tests/reports/load-${label}.json`,
  };
}

function endpointsFor(config) {
  const paths = config.scenario === "public"
    ? PUBLIC_PATHS
    : config.scenario === "admin"
      ? ADMIN_PATHS
      : [...PUBLIC_PATHS, ...ADMIN_PATHS];
  return paths.map((path) => ({
    path,
    requiresAuth: !PUBLIC_PATHS.includes(path),
  }));
}

async function getJson(config, endpoint) {
  const headers = {
    Accept: "application/json",
    "Cache-Control": "no-store",
  };
  if (endpoint.requiresAuth) headers.Authorization = `Bearer ${config.token}`;

  const response = await fetch(`${config.baseUrl}${endpoint.path}`, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  const raw = await response.arrayBuffer();
  const contentType = response.headers.get("content-type") ?? "";
  let bodyOk = false;
  let errorCode = null;
  if (contentType.includes("application/json")) {
    try {
      const body = JSON.parse(Buffer.from(raw).toString("utf8"));
      bodyOk = body?.success === true && body?.data !== undefined;
      errorCode = body?.error?.code ?? null;
    } catch {
      // Неуспешный JSON считается ошибкой.
    }
  }
  return {
    ok: response.status === 200 && bodyOk,
    status: response.status,
    bytes: raw.byteLength,
    error: errorCode,
  };
}

async function preflight(config, endpoints) {
  console.log(`API: ${config.baseUrl} | сценарий: ${config.scenario} | лимит RPS: ${config.rpsLimit || "без лимита"}`);
  for (const endpoint of endpoints) {
    let result;
    try {
      result = await getJson(config, endpoint);
    } catch (error) {
      fail(`Нет доступа к ${endpoint.path}: ${error.message}`);
    }
    if (!result.ok) {
      fail(`${endpoint.path}: HTTP ${result.status}, ${result.error ?? "неожиданный ответ"}. Нагрузка НЕ запущена.`);
    }
  }
  console.log(`Preflight: ${endpoints.length} маршрутов ответили корректно.`);
}

function percentile(sorted, percent) {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * percent;
  const low = Math.floor(index);
  const high = Math.ceil(index);
  return sorted[low] + (sorted[high] - sorted[low]) * (index - low);
}

function round(n, digits = 2) {
  return n === null ? null : Number(n.toFixed(digits));
}

function summary(samples, durationMs) {
  const times = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const good = samples.filter((sample) => sample.ok).length;
  const statuses = {};
  for (const sample of samples) {
    const code = sample.status === null ? sample.error : String(sample.status);
    statuses[code] = (statuses[code] ?? 0) + 1;
  }
  return {
    requests: samples.length,
    success: good,
    errors: samples.length - good,
    errorRatePercent: round(samples.length ? 100 * (samples.length - good) / samples.length : 0),
    rps: round(samples.length / (durationMs / 1000)),
    avgMs: round(times.length ? times.reduce((a, b) => a + b, 0) / times.length : null),
    p50Ms: round(percentile(times, 0.5)),
    p95Ms: round(percentile(times, 0.95)),
    p99Ms: round(percentile(times, 0.99)),
    minMs: round(times[0] ?? null),
    maxMs: round(times.at(-1) ?? null),
    bytesReceived: samples.reduce((a, b) => a + b.bytes, 0),
    statuses,
  };
}

async function readRssMb(pid) {
  const contents = await readFile(`/proc/${pid}/status`, "utf8");
  const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(contents);
  if (!match) fail(`У процесса ${pid} отсутствует VmRSS.`);
  return Number(match[1]) / 1024;
}

function rssSummary(values) {
  if (!values.length) return null;
  return {
    samples: values.length,
    minMb: round(Math.min(...values)),
    avgMb: round(values.reduce((a, b) => a + b, 0) / values.length),
    maxMb: round(Math.max(...values)),
  };
}

let interrupted = false;
process.on("SIGINT", () => {
  interrupted = true;
  console.error("\nПолучен Ctrl+C: завершаем активные запросы и сохраняем частичный отчёт.");
});

async function runPhase(config, endpoints, concurrency, seconds, measured) {
  const samples = [];
  const rssValues = [];
  let sequence = 0;
  let nextTicketMs = performance.now();

  async function waitForRequestSlot() {
    if (config.rpsLimit === 0) return;
    const slot = Math.max(nextTicketMs, performance.now());
    nextTicketMs = slot + 1000 / config.rpsLimit;
    const waitMs = slot - performance.now();
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  let rssErrorShown = false;
  const started = performance.now();
  const deadline = started + seconds * 1000;

  async function sampleRss() {
    if (config.pid === null) return;
    try {
      rssValues.push(await readRssMb(config.pid));
    } catch (error) {
      if (!rssErrorShown) {
        console.warn(`Не могу прочитать RSS PID ${config.pid}: ${error.message}`);
        rssErrorShown = true;
      }
    }
  }
  await sampleRss();
  const timer = setInterval(() => { void sampleRss(); }, 500);
  timer.unref();

  async function worker() {
    while (!interrupted && performance.now() < deadline) {
      await waitForRequestSlot();
      if (interrupted || performance.now() >= deadline) break;
      const endpoint = endpoints[sequence++ % endpoints.length];
      const start = performance.now();
      let result;
      try {
        result = await getJson(config, endpoint);
      } catch (error) {
        result = {
          ok: false,
          status: null,
          bytes: 0,
          error: error?.name === "TimeoutError" ? "TIMEOUT" : "NETWORK_ERROR",
        };
      }
      samples.push({
        path: endpoint.path,
        ms: performance.now() - start,
        ok: result.ok,
        status: result.status,
        bytes: result.bytes,
        error: result.error,
      });
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  clearInterval(timer);
  await sampleRss();
  const elapsedMs = performance.now() - started;
  const perEndpoint = Object.fromEntries(endpoints.map((endpoint) => [
    endpoint.path,
    summary(samples.filter((sample) => sample.path === endpoint.path), elapsedMs),
  ]));
  return {
    concurrency,
    intendedSeconds: seconds,
    actualSeconds: round(elapsedMs / 1000, 3),
    measured,
    ...summary(samples, elapsedMs),
    rss: rssSummary(rssValues),
    perEndpoint,
  };
}

function markdownReport(report) {
  const lines = [
    `# Northern Lights — нагрузочный тест: ${report.config.label}`,
    "",
    `Дата UTC: ${report.createdAt}`,
    `API: ${report.config.baseUrl}`,
    `Сценарий: ${report.config.scenario}`,
    `Фазы: ${report.config.phases.map((p) => `${p.concurrency}x${p.durationSeconds}`).join(", ")}`,
    `Ограничение RPS: ${report.config.rpsLimit === 0 ? "отсутствует" : report.config.rpsLimit + " запросов/с"}`,
    `Node: ${report.environment.node} | ОС: ${report.environment.platform} | CPU: ${report.environment.cpuCount}`,
    "",
    "> Тест отправляет только GET-запросы. Измеряется полное время ответа с чтением тела. Прогрев исключён из таблицы.",
    "",
    "| Параллельных клиентов | Запросов | RPS | Среднее, мс | P95, мс | P99, мс | Ошибок | Max RSS, МБ |",
    "|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const phase of report.phases) {
    lines.push(`| ${phase.concurrency} | ${phase.requests} | ${phase.rps} | ${phase.avgMs ?? "—"} | ${phase.p95Ms ?? "—"} | ${phase.p99Ms ?? "—"} | ${phase.errors} | ${phase.rss?.maxMb ?? "—"} |`);
  }
  lines.push("", "## По маршрутам", "");
  for (const phase of report.phases) {
    lines.push(`### ${phase.concurrency} параллельных клиентов`, "");
    lines.push("| GET-маршрут | Запросов | RPS | P95, мс | Ошибок |", "|---|---:|---:|---:|---:|");
    for (const [path, item] of Object.entries(phase.perEndpoint)) {
      lines.push(`| \`${path}\` | ${item.requests} | ${item.rps} | ${item.p95Ms ?? "—"} | ${item.errors} |`);
    }
    lines.push("");
  }
  if (report.interrupted) lines.push("**Запуск прерван пользователем, результаты частичные.**", "");
  lines.push("Метрики описывают конкретную тестовую среду и не являются результатом рефакторинга без сравнения с одинаковым запуском до изменений.");
  return lines.join("\n") + "\n";
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csvReport(report) {
  const header = [
    "scenario", "concurrency", "endpoint", "requests", "success", "errors",
    "errorRatePercent", "rps", "avgMs", "p50Ms", "p95Ms", "p99Ms",
    "minMs", "maxMs", "maxRssMb", "rpsLimit",
  ];
  const rows = [header];
  for (const phase of report.phases) {
    for (const [endpoint, metric] of [
      ["ALL", phase],
      ...Object.entries(phase.perEndpoint),
    ]) {
      rows.push([
        report.config.scenario, phase.concurrency, endpoint, metric.requests,
        metric.success, metric.errors, metric.errorRatePercent, metric.rps,
        metric.avgMs, metric.p50Ms, metric.p95Ms, metric.p99Ms, metric.minMs,
        metric.maxMs, phase.rss?.maxMb ?? "", report.config.rpsLimit,
      ]);
    }
  }
  return rows.map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}

async function saveReport(config, report) {
  const jsonPath = resolve(config.output);
  const mdPath = jsonPath.replace(/\.json$/i, "") + ".md";
  const csvPath = jsonPath.replace(/\.json$/i, "") + ".csv";
  await mkdir(dirname(jsonPath), { recursive: true });
  await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  await writeFile(mdPath, markdownReport(report), { mode: 0o600 });
  await writeFile(csvPath, csvReport(report), { mode: 0o600 });
  console.log(`\nJSON: ${jsonPath}\nMarkdown: ${mdPath}\nCSV: ${csvPath}`);
}

function printHelp() {
  console.log(`Northern Lights — нагрузочный тест (Node.js 20+, без зависимостей)

Пример:
  node tests/performance/load-test.mjs --scenario public --label before
  node tests/performance/load-test.mjs --scenario admin --label after
  node tests/performance/load-test.mjs --phases 10x15,30x15,50x15 --allow-high-load

Параметры:
  --url URL             API (по умолчанию NL_TEST_BASE_URL или 127.0.0.1:4001)
  --scenario NAME       public | admin | mixed (по умолчанию public)
  --phases CxS,...      Список фаз: C клиентов, S секунд (по умолчанию 2x8,5x8,10x8)
  --warmup SECONDS      Прогрев 0–30 секунд (по умолчанию 2)
  --timeout MS          Таймаут на запрос (по умолчанию 10000)
  --rps NUMBER          Лимит общего RPS (по умолчанию 25; 0 = без лимита)
  --pid PID             По желанию: RSS бэкенда на Linux /proc/PID/status
  --label NAME          Метка before/after и имя отчёта
  --output FILE         Путь JSON-отчёта (рядом будет .md)
  --allow-high-load     Разрешить до 200 клиентов и снятие лимита RPS (только тестовый сервер)
  --allow-remote        Разрешить внешний хост (только свой сервер)

В admin/mixed необходим NL_TEST_ADMIN_TOKEN. Пароли и токен в отчёт не записываются.
Тест выполняет ТОЛЬКО GET-запросы.
`);
}

async function main() {
  const config = parseConfig(process.argv.slice(2));
  if (config.help) return;
  const endpoints = endpointsFor(config);
  await preflight(config, endpoints);

  if (config.pid !== null) {
    try {
      await readRssMb(config.pid);
    } catch (error) {
      fail(`Ошибка PID ${config.pid}: ${error.message}`);
    }
  }

  if (config.warmupSeconds > 0) {
    console.log(`Прогрев: ${config.warmupSeconds} с, один клиент (не учитывается).`);
    await runPhase(config, endpoints, 1, config.warmupSeconds, false);
  }

  const phases = [];
  for (const phase of config.phases) {
    if (interrupted) break;
    console.log(`\nНагрузка: ${phase.concurrency} клиентов, ${phase.durationSeconds} с...`);
    const result = await runPhase(config, endpoints, phase.concurrency, phase.durationSeconds, true);
    phases.push(result);
    console.log(`  RPS=${result.rps}; avg=${result.avgMs}ms; P95=${result.p95Ms}ms; P99=${result.p99Ms}ms; ошибки=${result.errors}/${result.requests}`);
  }
  const report = {
    tool: "northern-lights-load-test/v1",
    createdAt: new Date().toISOString(),
    config: {
      baseUrl: config.baseUrl,
      scenario: config.scenario,
      label: config.label,
      phases: config.phases,
      timeoutMs: config.timeoutMs,
      warmupSeconds: config.warmupSeconds,
      pid: config.pid,
      rpsLimit: config.rpsLimit,
      paths: endpoints.map((endpoint) => endpoint.path),
    },
    environment: {
      host: hostname(),
      node: process.version,
      platform: `${platform()} ${release()}`,
      cpuCount: cpus().length,
      clientMemoryTotalMb: round(totalmem() / 1024 / 1024),
    },
    interrupted,
    phases,
  };
  await saveReport(config, report);
  if (phases.some((phase) => phase.errors > 0)) {
    console.error("Обнаружены ошибки API. Подробности — в JSON-отчёте.");
    process.exitCode = 1;
  } else if (interrupted || phases.length !== config.phases.length) {
    process.exitCode = 130;
  }
}

main().catch((error) => {
  console.error(`Ошибка теста: ${error.message}`);
  process.exitCode = 2;
});
