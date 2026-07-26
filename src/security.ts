const SECRET_KEY_NAMES =
  /^(private.?key|secret.?key|seed|seed.?phrase|mnemonic|recovery.?phrase)$/i;

export function assertNoSecretMaterial(value: unknown): void {
  if (value === null || typeof value !== 'object') return;

  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEY_NAMES.test(key)) {
      throw new Error(
        `Refusing secret-bearing field "${key}". CancelProof only accepts a public wallet address.`,
      );
    }
    assertNoSecretMaterial(child);
  }
}

export function parsePublicAccountBody(value: unknown): string {
  assertNoSecretMaterial(value);
  if (value === null || typeof value !== 'object') {
    throw new Error('Request body must be a JSON object');
  }
  const account = (value as { account?: unknown }).account;
  if (typeof account !== 'string' || account.trim() === '') {
    throw new Error('Request body requires a public "account" address');
  }
  return account.trim();
}

export function parseSignatureBody(value: unknown): {
  account: string;
  signature: string;
} {
  const account = parsePublicAccountBody(value);
  const transactionSignature = (value as { signature?: unknown }).signature;
  if (
    typeof transactionSignature !== 'string' ||
    transactionSignature.trim() === ''
  ) {
    throw new Error('Receipt callback requires the transaction signature');
  }
  return { account, signature: transactionSignature.trim() };
}
