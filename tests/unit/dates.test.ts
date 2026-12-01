import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, diffDays, isIsoDate, isValidTimeZone, relativeLabel, startOfWeek, todayIn, formatMinutes } from '../../src/shared/dates.ts';

test('"hoje" depende do fuso do usuário, não do UTC', () => {
  // 01/12 às 02:30 UTC ainda é 30/11 em São Paulo (UTC-3)
  const now = new Date('2026-12-01T02:30:00Z');
  assert.equal(todayIn('America/Sao_Paulo', now), '2026-11-30');
  assert.equal(todayIn('UTC', now), '2026-12-01');
  assert.equal(todayIn('Asia/Tokyo', now), '2026-12-01');
  // 23:59 em São Paulo continua sendo o mesmo dia
  assert.equal(todayIn('America/Sao_Paulo', new Date('2026-12-02T02:59:59Z')), '2026-12-01');
  assert.equal(todayIn('America/Sao_Paulo', new Date('2026-12-02T03:00:00Z')), '2026-12-02');
  // Fuso com meia hora e fusos extremos
  assert.equal(todayIn('Pacific/Kiritimati', new Date('2026-12-01T10:30:00Z')), '2026-12-02');
  assert.equal(todayIn('Pacific/Pago_Pago', new Date('2026-12-01T10:30:00Z')), '2026-11-30');
});

test('validação de fuso e de datas', () => {
  assert.equal(isValidTimeZone('America/Sao_Paulo'), true);
  assert.equal(isValidTimeZone('Marte/Base'), false);
  assert.equal(isIsoDate('2026-02-29'), false);
  assert.equal(isIsoDate('2028-02-29'), true);
  assert.equal(isIsoDate('01/12/2026'), false);
});

test('aritmética de datas sem horário de verão', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(startOfWeek('2026-12-01'), '2026-11-30'); // terça → segunda
  assert.equal(startOfWeek('2026-12-06'), '2026-11-30'); // domingo → segunda anterior
  assert.equal(diffDays('2026-12-08', '2026-12-01'), 7);
});

test('rótulos relativos e minutos', () => {
  assert.equal(relativeLabel('2026-12-01', '2026-12-01'), 'hoje');
  assert.equal(relativeLabel('2026-12-02', '2026-12-01'), 'amanhã');
  assert.equal(relativeLabel('2026-11-28', '2026-12-01'), 'há 3 dias');
  assert.equal(formatMinutes(135), '2h 15min');
  assert.equal(formatMinutes(60), '1h');
  assert.equal(formatMinutes(null), '0 min');
});
