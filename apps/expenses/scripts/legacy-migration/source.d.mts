export const PROTECTED_DIR: string;
export const DEFAULT_DUMP: string;
export const KEY_FILE: string;
export const TABLES: string[];
export function sha256(x: string | Uint8Array): string;
export function md5(s: string): string;
export function readSource(file?: string): {
  file: { path: string; bytes: number; mtimeMs: number; sha256: string };
  plaintext: { bytes: number; sha256: string };
  takenAt: string;
  tables: Record<string, Record<string, unknown>[]>;
};
