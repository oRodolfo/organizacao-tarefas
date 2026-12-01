import { defineConfig, devices } from 'playwright/test';

// Testes de navegador dos fluxos essenciais, no modo de demonstração.
// Requer um Postgres acessível em E2E_DATABASE_URL (banco separado do de desenvolvimento).
const port = Number(process.env.E2E_PORT ?? 3100);
const databaseUrl = process.env.E2E_DATABASE_URL ?? 'postgres://postgres:devpass@127.0.0.1:54329/planner_e2e?sslmode=disable';

export default defineConfig({
  testDir: '.',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${port}`,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'retain-on-failure',
    launchOptions: process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] } : undefined,
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 900 } } },
    { name: 'celular', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    // E2E_TARGET=vercel testa o pacote da Vercel (.vercel/output) num emulador local.
    command: process.env.E2E_TARGET === 'vercel' ? `node scripts/build-vercel.ts && node tests/helpers/vercel-emulator.ts ${port}` : 'node src/server/index.ts',
    cwd: '../..',
    url: `http://localhost:${port}/healthz`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      PORT: String(port),
      APP_URL: `http://localhost:${port}`,
      DATABASE_URL: databaseUrl,
      DEMO_MODE_ENABLED: 'true',
      ...(process.env.E2E_TARGET === 'vercel' ? { VERCEL: '1' } : {}),
    },
  },
});
