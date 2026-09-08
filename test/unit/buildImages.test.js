import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { buildImages } from '../../tasks/images/buildImages.js';
import CacheManager from '../../utils/CacheManager.js';
import Logger from '../../utils/Logger.js';
import { makeTmpDir, exists } from './helpers.js';

test('buildImagesは画像を最適化し、2回目はキャッシュ済みとしてスキップする', async (t) => {
  const dir = await makeTmpDir(t);
  const src = path.join(dir, 'source/images');
  const dist = path.join(dir, 'dist/images');
  await fs.mkdir(src, { recursive: true });
  const png = await sharp({
    create: {
      width: 2,
      height: 2,
      channels: 4,
      background: { r: 255, g: 0, b: 0, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  await fs.writeFile(path.join(src, 'image.png'), png);
  await fs.writeFile(path.join(src, 'photo.jpg'), png);
  await fs.writeFile(
    path.join(src, 'icon.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><!-- 削除対象 --><path d="M0 0h2v2H0z"/></svg>'
  );

  const cwd = process.cwd();
  process.chdir(dir);
  CacheManager.instances.clear();
  t.after(() => {
    process.chdir(cwd);
    CacheManager.instances.clear();
  });
  Logger.setLogLevel('error');

  const config = {
    paths: { src, dist },
    options: { convertToWebp: true, useCache: true },
  };
  await buildImages(config);

  const distPng = path.join(dist, 'image.png');
  assert.equal(await exists(distPng), true);
  assert.equal(await exists(path.join(dist, 'image.webp')), true);
  assert.equal(await exists(path.join(dist, 'photo.webp')), true);
  assert.doesNotMatch(
    await fs.readFile(path.join(dist, 'icon.svg'), 'utf8'),
    /削除対象/
  );
  const manifestPath = path.join(dir, '.dai-runner/cache/manifest.json');
  assert.equal(await exists(manifestPath), true);

  const past = new Date('2020-01-01T00:00:00Z');
  await fs.utimes(distPng, past, past);
  await buildImages(config);
  assert.equal((await fs.stat(distPng)).mtime.getTime(), past.getTime());
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  assert.equal(Object.keys(manifest.files).length, 3);
});

test('manifestに処理済みでも主出力またはWebPが無ければ再処理する', async (t) => {
  const dir = await makeTmpDir(t);
  const src = path.join(dir, 'source/images');
  const dist = path.join(dir, 'dist/images');
  await fs.mkdir(src, { recursive: true });
  const sourcePath = path.join(src, 'image.png');
  await sharp({
    create: {
      width: 2,
      height: 2,
      channels: 4,
      background: { r: 0, g: 0, b: 255, alpha: 1 },
    },
  })
    .png()
    .toFile(sourcePath);

  const cwd = process.cwd();
  process.chdir(dir);
  CacheManager.instances.clear();
  t.after(() => {
    process.chdir(cwd);
    CacheManager.instances.clear();
  });
  Logger.setLogLevel('error');

  const config = {
    paths: { src, dist },
    options: { convertToWebp: true, useCache: true },
  };
  await buildImages(config);
  const distPath = path.join(dist, 'image.png');
  await fs.unlink(distPath);

  await buildImages(config);

  assert.equal(await exists(distPath), true);
  const webpPath = path.join(dist, 'image.webp');
  assert.equal(await exists(webpPath), true);

  await fs.unlink(webpPath);
  await buildImages(config);

  assert.equal(await exists(webpPath), true);
});

test('manifestと全出力が揃っていれば再処理をスキップする', async (t) => {
  const dir = await makeTmpDir(t);
  const src = path.join(dir, 'source/images');
  const dist = path.join(dir, 'dist/images');
  await fs.mkdir(src, { recursive: true });
  const sourcePath = path.join(src, 'image.png');
  await sharp({
    create: {
      width: 2,
      height: 2,
      channels: 4,
      background: { r: 0, g: 255, b: 0, alpha: 1 },
    },
  })
    .png()
    .toFile(sourcePath);

  const cwd = process.cwd();
  process.chdir(dir);
  CacheManager.instances.clear();
  t.after(() => {
    process.chdir(cwd);
    CacheManager.instances.clear();
  });
  Logger.setLogLevel('error');

  const config = {
    paths: { src, dist },
    options: { convertToWebp: true, useCache: true },
  };
  await buildImages(config);
  const distPath = path.join(dist, 'image.png');
  const webpPath = path.join(dist, 'image.webp');
  const past = new Date('2020-01-01T00:00:00Z');
  await Promise.all([
    fs.utimes(distPath, past, past),
    fs.utimes(webpPath, past, past),
  ]);

  await buildImages(config);

  assert.equal((await fs.stat(distPath)).mtime.getTime(), past.getTime());
  assert.equal((await fs.stat(webpPath)).mtime.getTime(), past.getTime());
});

test('manifest未記録なら主出力が先に存在してもWebPを生成して記録する', async (t) => {
  const dir = await makeTmpDir(t);
  const src = path.join(dir, 'source/images');
  const dist = path.join(dir, 'dist/images');
  await Promise.all([
    fs.mkdir(src, { recursive: true }),
    fs.mkdir(dist, { recursive: true }),
  ]);
  const sourcePath = path.join(src, 'image.png');
  const distPath = path.join(dist, 'image.png');
  await sharp({
    create: {
      width: 2,
      height: 2,
      channels: 4,
      background: { r: 255, g: 128, b: 0, alpha: 1 },
    },
  })
    .png()
    .toFile(sourcePath);
  await fs.copyFile(sourcePath, distPath);

  const cwd = process.cwd();
  process.chdir(dir);
  CacheManager.instances.clear();
  t.after(() => {
    process.chdir(cwd);
    CacheManager.instances.clear();
  });

  await buildImages({
    paths: { src, dist },
    options: { convertToWebp: true, useCache: true },
  });

  const webpPath = path.join(dist, 'image.webp');
  const manifest = JSON.parse(
    await fs.readFile(path.join(dir, '.dai-runner/cache/manifest.json'), 'utf8')
  );
  assert.equal(await exists(webpPath), true);
  assert.equal(manifest.files[sourcePath].distPath, distPath);
  assert.equal(manifest.files[sourcePath].webpPath, webpPath);
});
