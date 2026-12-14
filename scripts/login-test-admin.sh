#!/usr/bin/env bash
set -euo pipefail

# Используйте только для отдельной БД: backend должен слушать 127.0.0.1:4011.
# Пароль и код никогда не записываются в файлы и не выводятся в консоль.
read -r -p "Логин тестового администратора: " TEST_USERNAME
read -r -s -p "Пароль тестового администратора: " TEST_PASSWORD
printf '\n' >&2
read -r -p "Текущий код Google Authenticator: " TEST_OTP

TEST_USERNAME="$TEST_USERNAME" \
TEST_PASSWORD="$TEST_PASSWORD" \
TEST_OTP="$TEST_OTP" \
node --input-type=module <<'JS'
const url = "http://127.0.0.1:4001/api/v1/auth/login";
const response = await fetch(url, {
  method: "POST",
  headers: { "Content-Type": "application/json", Accept: "application/json" },
  body: JSON.stringify({
    username: process.env.TEST_USERNAME,
    password: process.env.TEST_PASSWORD,
    otp: process.env.TEST_OTP,
  }),
  signal: AbortSignal.timeout(20_000),
});
const body = await response.json();
if (response.status !== 200 || !body.success || !body.data?.accessToken) {
  process.stderr.write(
    `Ошибка входа HTTP ${response.status}: ${body.error?.code ?? "UNKNOWN"}\n`,
  );
  process.exitCode = 1;
} else {
  process.stdout.write(body.data.accessToken);
}
JS
