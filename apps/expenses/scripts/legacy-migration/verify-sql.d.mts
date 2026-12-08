export function verificationSql(): string;
export function schemaSql(): string;
export function expectedFingerprint(tables: Record<string, Record<string, unknown>[]>): Record<string, unknown>;
export function differences(expected: unknown, actual: unknown, path?: string): string[];
export function invariantFailures(f: unknown): string[];
