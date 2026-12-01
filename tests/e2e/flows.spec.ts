import { expect, test, type Locator, type Page } from 'playwright/test';

function todayInSaoPaulo(offsetDays = 0): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const d = new Date(`${parts}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

async function startDemo(page: Page) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
  page.on('response', (r) => {
    // 401 de /api/session antes de entrar é esperado; demais falhas não.
    if (r.status() >= 500) problems.push(`HTTP ${r.status()} ${r.url()}`);
  });
  await page.goto('/');
  await expect(page).toHaveURL(/\/entrar$/);
  await expect(page.getByTestId('github-pending')).toBeVisible();
  await page.getByRole('button', { name: 'Explorar o modo demonstração' }).click();
  await expect(page.getByRole('heading', { name: 'Meu dia' })).toBeVisible();
  await expect(page.getByTestId('demo-banner')).toBeVisible();
  return problems;
}

/** Arrasta com o mouse em vários passos, como uma pessoa (o dragTo padrão usa poucos passos). */
async function dragWithMouse(page: Page, source: Locator, target: Locator) {
  await source.scrollIntoViewIfNeeded();
  const s = (await source.boundingBox())!;
  await page.mouse.move(s.x + s.width / 2, s.y + 14);
  await page.mouse.down();
  const t = (await target.boundingBox())!;
  const vh = page.viewportSize()!.height;
  // Solta num ponto visível do alvo (pontos fora da janela não recebem eventos de arrastar).
  await page.mouse.move(t.x + t.width / 2, Math.min(t.y + t.height - 24, vh - 16), { steps: 12 });
  await page.mouse.up();
}

const card = (page: Page, title: string) => page.getByTestId('task-card').filter({ has: page.getByRole('button', { name: title, exact: true }) });

test('criar tarefa pessoal para hoje e concluir', async ({ page }) => {
  const problems = await startDemo(page);
  await expect(page.getByTestId('stat-done')).toHaveText('1 de 5');
  await page.getByLabel('Título da nova tarefa').fill('Revisar PR do colega');
  await page.getByLabel('Estimativa em minutos').fill('25');
  await page.getByRole('button', { name: 'Adicionar' }).click();
  const c = card(page, 'Revisar PR do colega');
  await expect(c).toBeVisible();
  await expect(page.getByTestId('stat-done')).toHaveText('1 de 6');
  await expect(page.getByTestId('stat-remaining')).toHaveText('3h 55min');
  await c.getByRole('button', { name: 'Começar' }).click();
  await expect(c).toHaveAttribute('data-status', 'in_progress');
  await c.getByRole('button', { name: 'Concluir' }).click();
  await expect(c).toHaveAttribute('data-status', 'done');
  await expect(page.getByTestId('stat-done')).toHaveText('2 de 6');
  expect(problems).toEqual([]);
});

test('pendências anteriores aparecem e são reagendadas só por escolha do usuário', async ({ page }) => {
  const problems = await startDemo(page);
  const overdue = page.getByTestId('overdue-section');
  await expect(overdue.getByTestId('task-card')).toHaveCount(2);
  // Reagenda uma pendência para amanhã pelo menu
  const c = card(page, 'Organizar notas da reunião de sprint');
  await c.getByTestId('reschedule-menu').click();
  await page.getByRole('menuitem', { name: 'Amanhã' }).click();
  await expect(overdue.getByTestId('task-card')).toHaveCount(1);
  await expect(card(page, 'Organizar notas da reunião de sprint')).toHaveCount(0);
  // Traz a restante para hoje
  await page.getByRole('button', { name: 'Trazer todas para hoje' }).click();
  await expect(page.getByTestId('overdue-section')).toHaveCount(0);
  await expect(page.getByTestId('today-list').getByRole('button', { name: 'Atualizar dependências do painel', exact: true })).toBeVisible();
  // Planejamento mostra a tarefa reagendada no dia seguinte
  await page.getByRole('link', { name: 'Planejamento' }).first().click();
  const tomorrow = todayInSaoPaulo(1);
  const weekRange = page.getByTestId('week-range');
  await expect(weekRange).toBeVisible();
  const dayCol = page.getByTestId(`day-${tomorrow}`);
  if (await dayCol.count()) {
    await expect(dayCol.getByRole('button', { name: 'Organizar notas da reunião de sprint', exact: true })).toBeVisible();
  }
  expect(problems).toEqual([]);
});

test('planejar tarefa sem data para um dia da semana (arrastar no desktop, menu no celular)', async ({ page, isMobile }) => {
  const problems = await startDemo(page);
  await page.goto('/planejamento');
  const unplanned = page.getByTestId('unplanned');
  const title = 'Refatorar serviço de autenticação';
  await expect(unplanned.getByRole('button', { name: title, exact: true })).toBeVisible();
  const target = todayInSaoPaulo(0);
  if (!isMobile) {
    await dragWithMouse(page, card(page, title), page.getByTestId(`day-${target}`));
  } else {
    await card(page, title).getByTestId('reschedule-menu').click();
    await page.getByRole('menuitem', { name: 'Hoje' }).click();
  }
  await expect(page.getByTestId(`day-${target}`).getByRole('button', { name: title, exact: true })).toBeVisible();
  await expect(unplanned.getByRole('button', { name: title, exact: true })).toHaveCount(0);
  await page.goto('/');
  await expect(page.getByTestId('today-list').getByRole('button', { name: title, exact: true })).toBeVisible();
  expect(problems).toEqual([]);
});

test('mover cartões entre colunas do quadro (arrastar e menu) e filtrar', async ({ page, isMobile }) => {
  const problems = await startDemo(page);
  await page.goto('/quadro');
  const title = 'Estudar padrões de projeto: Strategy';
  const todo = page.getByTestId('column-todo');
  await expect(todo.getByRole('button', { name: title, exact: true })).toBeVisible();
  if (!isMobile) {
    await dragWithMouse(page, card(page, title), page.getByTestId('column-in_progress'));
  } else {
    await card(page, title).getByTestId('move-menu').click();
    await page.getByRole('menuitem', { name: 'Em andamento' }).click();
  }
  await expect(page.getByTestId('column-in_progress').getByRole('button', { name: title, exact: true })).toBeVisible();
  // Menu de teclado: mover para Em revisão
  await card(page, title).getByTestId('move-menu').click();
  await page.getByRole('menuitem', { name: 'Em revisão' }).click();
  await expect(page.getByTestId('column-in_review').getByRole('button', { name: title, exact: true })).toBeVisible();
  // Filtro por prioridade
  await page.getByLabel('Filtrar por prioridade').selectOption('urgent');
  await expect(page.getByTestId('task-card')).toHaveCount(1);
  await page.getByLabel('Filtrar por prioridade').selectOption('all');
  await page.getByLabel('Filtrar por repositório').selectOption('none');
  for (const c of await page.getByTestId('task-card').all()) await expect(c).not.toContainText('exemplo/');
  expect(problems).toEqual([]);
});

test('detalhes: data planejada separada do prazo e histórico', async ({ page }) => {
  const problems = await startDemo(page);
  await card(page, 'Responder e-mail do orientador do TCC').getByRole('button', { name: 'Responder e-mail do orientador do TCC', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Detalhes da tarefa' })).toBeVisible();
  const due = todayInSaoPaulo(7);
  await dialog.getByLabel('Prazo final (opcional)').fill(due);
  await dialog.getByLabel('Estimativa (minutos)').fill('30');
  await dialog.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByTestId('toast-success').filter({ hasText: 'Alterações salvas.' })).toBeVisible();
  await expect(dialog.getByText(/Alterado: .*prazo/)).toBeVisible();
  await expect(dialog.getByLabel('Data planejada (quando fazer)')).toHaveValue(todayInSaoPaulo(0));
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Continua planejada para hoje mesmo com prazo na semana que vem
  await expect(page.getByTestId('today-list').getByRole('button', { name: 'Responder e-mail do orientador do TCC', exact: true })).toBeVisible();
  expect(problems).toEqual([]);
});

test('tarefa de exemplo vinculada não finge alteração no GitHub', async ({ page }) => {
  const problems = await startDemo(page);
  const c = card(page, 'Escrever testes do componente de filtros');
  await c.getByRole('button', { name: 'Concluir' }).click();
  await expect(page.getByText('Modo demonstração: nenhuma issue real foi alterada.').first()).toBeVisible();
  await page.goto('/configuracoes');
  await expect(page.getByTestId('demo-integration')).toContainText('Nenhuma conexão com o GitHub é feita');
  expect(problems).toEqual([]);
});

test('layout sem rolagem horizontal e tema escuro', async ({ page }) => {
  await startDemo(page);
  for (const path of ['/', '/quadro', '/planejamento', '/configuracoes']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    // O quadro rola horizontalmente dentro do próprio contêiner no celular, não a página.
    expect(overflow, `rolagem horizontal em ${path}`).toBeLessThanOrEqual(0);
  }
  await page.getByTestId('theme-menu').click();
  await page.getByRole('menuitem', { name: 'Escuro' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
});
