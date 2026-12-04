import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {
  recoverMissedImages,
  watchImages,
} from '../../tasks/images/watchImages.js';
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

test('APNG 削除時は所有していない同名 WebP を残す', async (t) => {
  const dir = await makeTmpDir(t);
  const src = path.join(dir, 'src');
  const dist = path.join(dir, 'dist');
  await fs.mkdir(src, { recursive: true });
  await fs.mkdir(dist, { recursive: true });
  const sourcePath = path.join(src, 'manual.apng');
  const distPath = path.join(dist, 'manual.apng');
  const webpPath = path.join(dist, 'manual.webp');
  await fs.writeFile(distPath, 'source');
  await fs.writeFile(webpPath, 'hand-authored');

  const cwd = process.cwd();
  process.chdir(dir);
  CacheManager.instances.clear();
  const watcher = watchImages({
    paths: { src, dist },
    options: { useCache: true },
  });
  t.after(async () => {
    await watcher.close();
    process.chdir(cwd);
    CacheManager.instances.clear();
  });
  await new Promise((resolve) => watcher.once('ready', resolve));
  watcher.emit('unlink', sourcePath);

  const deadline = Date.now() + 2000;
  while ((await exists(distPath)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(await exists(distPath), false);
  assert.equal(await fs.readFile(webpPath, 'utf8'), 'hand-authored');
});

test('キャッシュ無効の静止 PNG 削除時は従来どおり WebP も削除する', async (t) => {
  const dir = await makeTmpDir(t);
  const src = path.join(dir, 'src');
  const dist = path.join(dir, 'dist');
  await fs.mkdir(src, { recursive: true });
  await fs.mkdir(dist, { recursive: true });
  const sourcePath = path.join(src, 'ordinary.png');
  const distPath = path.join(dist, 'ordinary.png');
  const webpPath = path.join(dist, 'ordinary.webp');
  await fs.writeFile(distPath, 'old-png');
  await fs.writeFile(webpPath, 'old-webp');

  const watcher = watchImages({
    paths: { src, dist },
    options: { useCache: false },
  });
  t.after(() => watcher.close());
  await new Promise((resolve) => watcher.once('ready', resolve));
  watcher.emit('unlink', sourcePath);

  const deadline = Date.now() + 2000;
  while ((await exists(webpPath)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(await exists(distPath), false);
  assert.equal(await exists(webpPath), false);
});
