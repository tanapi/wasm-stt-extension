import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const rootDir = resolve(import.meta.dirname, '..');

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (full.endsWith('.ts') || full.endsWith('.html')) {
      results.push(full);
    }
  }
  return results;
}

describe('MV3 マニフェスト最小権限・CSP・プライバシー静的検証', () => {
  const manifest = JSON.parse(
    readFileSync(resolve(rootDir, 'public/manifest.json'), 'utf-8'),
  ) as {
    manifest_version: number;
    name: string;
    action: { default_popup: string };
    permissions: string[];
    host_permissions?: string[];
    optional_host_permissions?: string[];
    content_scripts?: Array<{ matches: string[] }>;
    commands: Record<string, { suggested_key?: { default?: string; mac?: string } }>;
    content_security_policy: { extension_pages: string };
  };

  it('サイトへのアクセスは任意権限として要求する', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toEqual(['activeTab', 'scripting', 'offscreen', 'storage']);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.optional_host_permissions).toEqual(['https://*/*', 'http://*/*']);
    expect(manifest.optional_host_permissions).not.toContain('<all_urls>');
    expect(manifest.optional_host_permissions).not.toContain('*://*/*');
    expect(manifest.content_scripts).toBeUndefined();
  });

  it('CSP に unsafe-eval やリモートスクリプト許可がなく wasm-unsafe-eval のみ許可する', () => {
    const csp = manifest.content_security_policy.extension_pages;
    expect(csp).toContain("'self'");
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(csp).not.toMatch(/(?<!wasm-)unsafe-eval/);
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('https://');
    expect(csp).not.toContain('http://');
  });

  it('拡張名とツールバーのサイト設定を定義する', () => {
    expect(manifest.name).toBe('wasm-stt-extension');
    expect(manifest.action.default_popup).toBe('options/site-access.html');
    expect(manifest.commands).toBeUndefined();
  });

  it('src/ 配下で innerHTML / eval / クラウドSTT API 呼び出しを使用していない', () => {
    const files = walkFiles(resolve(rootDir, 'src'));
    for (const file of files) {
      const content = readFileSync(file, 'utf-8');
      expect(content, `${file} must not use innerHTML`).not.toContain('.innerHTML');
      expect(content, `${file} must not use eval()`).not.toMatch(/\beval\s*\(/);
      expect(content, `${file} must not reference OpenAI cloud API`).not.toContain(
        'api.openai.com',
      );
      expect(content, `${file} must not reference Google Speech cloud API`).not.toContain(
        'speech.googleapis.com',
      );
    }
  });
});
