import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function getTypeScriptFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...getTypeScriptFiles(path));
    else if (entry.name.endsWith('.ts')) files.push(path);
  }
  return files;
}

describe('Singleton Architecture', () => {
  it('has exactly two Semaphore instantiations (puppeteer, inline), both in config/runtime.ts', () => {
    const srcDir = join(__dirname, '../../src');
    const files = getTypeScriptFiles(srcDir);
    const instantiations: string[] = [];
    const matchRe = /new\s+Semaphore\s*\(/g;

    for (const file of files) {
      const content = readFileSync(file, 'utf-8');
      const n = content.match(matchRe)?.length ?? 0;
      for (let i = 0; i < n; i++) instantiations.push(file);
    }

    expect(instantiations).toHaveLength(2);
    for (const f of instantiations) expect(f.replace(/\\/g, '/')).toContain('config/runtime.ts');
  });
});
