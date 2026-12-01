export type EstimateUnit = 'hours' | 'minutes';

export function estimateMinutes(value: string, unit: EstimateUnit): number | null {
  if (!value.trim()) return null;
  return Math.round(Number(value.replace(',', '.')) * (unit === 'hours' ? 60 : 1));
}

export function convertEstimate(value: string, from: EstimateUnit, to: EstimateUnit): string {
  if (!value.trim() || from === to) return value;
  const minutes = estimateMinutes(value, from)!;
  return String(to === 'hours' ? Number((minutes / 60).toFixed(6)) : minutes);
}
