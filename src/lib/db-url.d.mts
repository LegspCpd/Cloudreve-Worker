/**
 * Type declarations for db-url.mjs (shared by the Worker bundle and the CLI
 * scripts; see the module comment for semantics).
 */
export type DbProviderName = 'neon' | 'postgres';

export function normalizeDbUrl(raw: string): string;
export function assertPostgresUrl(url: string): URL;
export function providerOfUrl(url: string): DbProviderName;
export function explicitProvider(value: string | undefined): DbProviderName | null;
export function isLocalDbHost(hostname: string): boolean;
export function defaultPgSsl(url: string): 'prefer' | undefined;
export function sameDatabaseTarget(a: string, b: string): boolean;
export function adaptPgUrlForRuntime(
  url: string,
  options?: { workers?: boolean },
): { url: string; adjustments: string[]; channelBindingRequired: boolean };
