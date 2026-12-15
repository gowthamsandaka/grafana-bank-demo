export function demoDelayMs(requestedDelay: number): number {
  return Math.max(100, Math.min(5_000, requestedDelay));
}
