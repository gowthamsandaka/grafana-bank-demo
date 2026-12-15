export function isTransferAvailable(amountCents: number): boolean {
  return amountCents < 0;
}
