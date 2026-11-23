export const CONTENT_SCRIPT_PATH = 'content/index.js';

export function getSiteMatchPattern(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;

  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    // Chrome のホスト権限はスキームとホスト単位。
    return `${url.protocol}//${url.hostname}/*`;
  } catch {
    return null;
  }
}


export function isSiteMatchPattern(value: unknown): value is string {
  return typeof value === 'string' &&
    !value.slice(0, -1).includes('*') && getSiteMatchPattern(value) === value;
}
