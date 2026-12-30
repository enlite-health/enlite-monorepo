import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '../../../..');
const ADAPTER = join(SRC, 'infrastructure', 'chat', 'engine') + sep;

describe('engine SDK boundary', () => {
  it('only the adapter folder writes the name of the SDK', () => {
    const naming = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.(tsx?|jsx?|json|css)$/.test(file))
      .map((file) => join(SRC, file))
      .filter((file) => /tinode/i.test(readFileSync(file, 'utf8')));

    expect(naming.filter((file) => !file.startsWith(ADAPTER))).toEqual([]);
    expect(naming.filter((file) => file.startsWith(ADAPTER)).length).toBeGreaterThan(0);
  });
});
