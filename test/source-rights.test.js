import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('curated source playlists retain provenance and a rights warning', async () => {
  const sourceFiles = (await readdir(join(root, 'sources'))).filter((name) => name.endsWith('.m3u'));
  assert.ok(sourceFiles.length > 0);

  for (const filename of sourceFiles) {
    const contents = await readFile(join(root, 'sources', filename), 'utf8');
    assert.match(contents, /(?:source page|candidate snapshot)/i, `${filename} must retain source provenance`);
    assert.match(contents, /(?:redistribut|permission|license|rights).*(?:not|independently|verify|blanket)|(?:not|independently|verify|blanket).*(?:redistribut|permission|license|rights)/i,
      `${filename} must not imply availability grants redistribution rights`);
  }
});

test('source rights register records the unverified status and distinguishes code license from broadcast rights', async () => {
  const register = await readFile(join(root, 'SOURCES.md'), 'utf8');
  assert.match(register, /No entry above is certified as licensed/i);
  assert.match(register, /no code `LICENSE` file/i);
  assert.match(register, /underlying broadcasts/i);
});
