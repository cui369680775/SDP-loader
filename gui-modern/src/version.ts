export function semanticVersionAtLeast(actual: string, expected: string): boolean {
  const parse = (value: string) => value.trim().replace(/^v/i, "").split(".").slice(0, 3).map((part) => Number.parseInt(part, 10) || 0);
  const actualParts = parse(actual);
  const expectedParts = parse(expected);
  for (let index = 0; index < 3; index += 1) {
    const actualPart = actualParts[index] || 0;
    const expectedPart = expectedParts[index] || 0;
    if (actualPart !== expectedPart) return actualPart > expectedPart;
  }
  return true;
}
