import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { recoverMissedImages } from '../../tasks/images/watchImages.js';
import CacheManager from '../../utils/CacheManager.js';
import { exists, makeTmpDir } from './helpers.js';

test('取りこぼし回収は1秒以内に一斉追加された80画像をすべて処理する', async (t) => {
  const dir = await makeTmpDir(t);
  const src = path.join(dir, 'source/images');
  const dist = path.join(dir, 'dist/images');
  await fs.mkdir(src, { recursive: true });
  const png = await sharp({
    create: {
      width: 2,
      height: 2,
      channels: 4,
      background: { r: 0, g: 128, b: 255, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  const names = Array.from(
    { length: 80 },
    (_, index) => `burst-${String(index + 1).padStart(2, '0')}.png`
  );
  await Promise.all(
    names.map((name) => fs.writeFile(path.join(src, name), png))
  );

  const cwd = process.cwd();
  process.chdir(dir);
  CacheManager.instances.clear();
  t.after(() => {
    process.chdir(cwd);
    CacheManager.instances.clear();
  });

  await recoverMissedImages({
    paths: { src, dist },
    options: { convertToWebp: true, useCache: true, concurrency: 8 },
  });

  for (const name of names) {
    assert.equal(await exists(path.join(dist, name)), true, name);
    assert.equal(
      await exists(path.join(dist, name.replace(/\.png$/, '.webp'))),
      true,
      name
    );
  }
  const manifest = JSON.parse(
    await fs.readFile(path.join(dir, '.dai-runner/cache/manifest.json'), 'utf8')
  );
  assert.equal(Object.keys(manifest.files).length, 80);
});
