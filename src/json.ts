export function jsonSafe(value: unknown): unknown {
  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (Array.isArray(value)) {
    return value.map(jsonSafe);
  }

  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, jsonSafe(child)]),
    );
  }

  return value;
}

export function stringifyJson(value: unknown, pretty = false): string {
  return JSON.stringify(jsonSafe(value), null, pretty ? 2 : undefined);
}
