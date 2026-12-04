import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { optimizeImages } from '../../tasks/images/optimizeImages.js';
import { isAnimatedPng } from '../../tasks/images/isAnimatedPng.js';
import CacheManager from '../../utils/CacheManager.js';
import { makeTmpDir, exists } from './helpers.js';

test('監視中に処理前へ消えたファイルはエラーにせずスキップする', async (t) => {
  const dir = await makeTmpDir(t);
  const src = path.join(dir, 'src');
  const dist = path.join(dir, 'dist');
  await fs.mkdir(src, { recursive: true });
  const gone = path.join(src, 'gone.png');

  for (const useCache of [false, true]) {
    await assert.doesNotReject(
      optimizeImages(src, dist, {
        filePath: gone,
        useCache,
        convertToWebp: true,
      })
    );
    assert.equal(await exists(path.join(dist, 'gone.png')), false);
    assert.equal(await exists(path.join(dist, 'gone.webp')), false);
  }
});

const apng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAACGFjVEwAAAACAAAAA2qEwsoAAAAaZmNUTAAAAAAAAAADAAAAAgAAAAAAAAAAAAMAGQAAWxYSEQAAABpJREFUeJw1xqEBAAAMAiDc/z9rGomUInAfGC86AgRTmPu1AAAAGmZjVEwAAAABAAAAAwAAAAIAAAAAAAAAAAAGABkAAAiFd7UAAAAVZmRBVAAAAAJ4nGNgwAT/GxgYGBgACJQBgM/HGv0AAAAASUVORK5CYII=',
  'base64'
);
const animatedWebp = Buffer.from(
  'UklGRogAAABXRUJQVlA4WAoAAAASAAAAAgAAAQAAQU5JTQYAAAAAAAAAAwBBTk1GKgAAAAAAAAAAAAIAAAEAAHgAAANWUDhMEQAAAC8CQAAQDxDzH/MfjAmI6H8EAEFOTUYqAAAAAAAAAAAAAQAAAQAA8AAAAlZQOEwRAAAALwFAABAPEDH/AxiMEYjofwgA',
  'base64'
);

test('APNG とアニメ WebP は全フレームを保って出力する', async (t) => {
  const dir = await makeTmpDir(t);
  const src = path.join(dir, 'src');
  const dist = path.join(dir, 'dist');
  await fs.mkdir(src, { recursive: true });
  await fs.writeFile(path.join(src, 'animation.png'), apng);
  await fs.writeFile(path.join(src, 'animation.webp'), animatedWebp);
  assert.equal(await isAnimatedPng(path.join(src, 'animation.png')), true);
  const damagedControl = Buffer.from(apng);
  damagedControl.writeUInt32BE(7, 33);
  await fs.writeFile(path.join(src, 'damaged.png'), damagedControl);
  assert.equal(await isAnimatedPng(path.join(src, 'damaged.png')), true);

  await optimizeImages(src, dist, {
    convertToWebp: false,
    convertToAvif: true,
    useCache: false,
  });

  assert.deepEqual(await fs.readFile(path.join(dist, 'animation.png')), apng);
  assert.deepEqual(
    await fs.readFile(path.join(dist, 'animation.webp')),
    animatedWebp
  );
  assert.equal(await exists(path.join(dist, 'animation.avif')), false);
});

const hasPillow =
  spawnSync('python3', ['-c', 'from PIL import Image'], {
    stdio: 'ignore',
  }).status === 0;

test(
  'APNG の軽いアニメ WebP を生成し、旧静止キャッシュを更新する',
  {
    skip: !hasPillow,
  },
  async (t) => {
    const dir = await makeTmpDir(t);
    const src = path.join(dir, 'src');
    const dist = path.join(dir, 'dist');
    await fs.mkdir(src, { recursive: true });
    const sourcePath = path.join(src, 'looped.png');
    const distPath = path.join(dist, 'looped.png');
    const webpPath = path.join(dist, 'looped.webp');
    await fs.writeFile(sourcePath, apng);

    const cwd = process.cwd();
    process.chdir(dir);
    CacheManager.instances.clear();
    t.after(() => {
      process.chdir(cwd);
      CacheManager.instances.clear();
    });

    const options = { convertToWebp: true, useCache: true };
    await optimizeImages(src, dist, options);
    assert.deepEqual(await fs.readFile(distPath), apng);
    assert.equal((await fs.stat(webpPath)).size < apng.length, true);
    assert.deepEqual(
      (({ pages, loop, delay }) => ({ pages, loop, delay }))(
        await sharp(webpPath).metadata()
      ),
      { pages: 2, loop: 3, delay: [120, 240] }
    );

    await sharp(sourcePath).png().toFile(path.join(dir, 'first.png'));
    await fs.copyFile(path.join(dir, 'first.png'), distPath);
    await sharp(sourcePath).webp().toFile(webpPath);
    const avifPath = path.join(dist, 'looped.avif');
    await sharp(sourcePath).avif().toFile(avifPath);
    const manifestPath = path.join(dir, '.dai-runner/cache/manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    manifest.optionsHash = 'before-apng-support';
    manifest.files[sourcePath].avifPath = avifPath;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    CacheManager.instances.clear();

    await optimizeImages(src, dist, options);
    assert.deepEqual(await fs.readFile(distPath), apng);
    assert.equal((await sharp(webpPath).metadata()).pages, 2);
    assert.equal(await exists(avifPath), false);

    const suppliedAvif = await sharp(sourcePath).avif().toBuffer();
    await fs.writeFile(path.join(src, 'looped.avif'), suppliedAvif);
    await fs.writeFile(avifPath, suppliedAvif);
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    CacheManager.instances.clear();
    await optimizeImages(src, dist, { ...options, filePath: sourcePath });
    assert.deepEqual(await fs.readFile(avifPath), suppliedAvif);

    await fs.unlink(path.join(src, 'looped.avif'));
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    CacheManager.instances.clear();
    await optimizeImages(src, path.join(dir, 'new-dist'), options);
    assert.deepEqual(await fs.readFile(avifPath), suppliedAvif);
  }
);

test('同名の PNG がある APNG はその WebP を上書きしない', async (t) => {
  const dir = await makeTmpDir(t);
  const src = path.join(dir, 'src');
  const dist = path.join(dir, 'dist');
  await fs.mkdir(src, { recursive: true });
  await fs.writeFile(path.join(src, 'same.apng'), apng);
  await sharp(apng).png().toFile(path.join(src, 'same.png'));

  await optimizeImages(src, dist, { convertToWebp: true, useCache: false });

  assert.deepEqual(await fs.readFile(path.join(dist, 'same.apng')), apng);
  assert.equal(
    (await sharp(path.join(dist, 'same.webp')).metadata()).pages,
    undefined
  );
});

test(
  'キャッシュ無効の再処理でも自身のアニメ WebP を更新する',
  {
    skip: !hasPillow,
  },
  async (t) => {
    const dir = await makeTmpDir(t);
    const src = path.join(dir, 'src');
    const dist = path.join(dir, 'dist');
    await fs.mkdir(src, { recursive: true });
    const sourcePath = path.join(src, 'retry.png');
    const webpPath = path.join(dist, 'retry.webp');
    await fs.writeFile(sourcePath, apng);
    const options = { convertToWebp: true, useCache: false };
    await optimizeImages(src, dist, options);
    assert.equal((await sharp(webpPath).metadata()).pages, 2);

    await sharp(sourcePath).webp().toFile(path.join(dir, 'stale.webp'));
    await fs.copyFile(path.join(dir, 'stale.webp'), webpPath);
    await optimizeImages(src, dist, options);
    assert.equal((await sharp(webpPath).metadata()).pages, 2);
  }
);
