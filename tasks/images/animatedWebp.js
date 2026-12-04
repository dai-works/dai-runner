import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import Logger from '../../utils/Logger.js';

const execFileAsync = promisify(execFile);
const helperPath = fileURLToPath(
  new URL('./animated_webp.py', import.meta.url)
);
const generatedAnimatedWebps = new Map();

export function getGeneratedAnimatedWebp(srcPath) {
  return generatedAnimatedWebps.get(srcPath) || null;
}

export function forgetGeneratedAnimatedWebp(srcPath) {
  generatedAnimatedWebps.delete(srcPath);
}

export async function hasCompetingSource(srcPath) {
  const stem = path.basename(srcPath, path.extname(srcPath)).toLowerCase();
  const ownName = path.basename(srcPath);
  const siblings = await fs.readdir(path.dirname(srcPath)).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return siblings.some((name) => {
    const ext = path.extname(name).toLowerCase();
    return (
      name !== ownName &&
      ['.jpg', '.jpeg', '.png', '.apng', '.webp'].includes(ext) &&
      path.basename(name, path.extname(name)).toLowerCase() === stem
    );
  });
}

export async function generateAnimatedWebp(
  srcPath,
  distPath,
  previousWebpPath = null
) {
  const webpPath = distPath.replace(/\.[^.]+$/i, '.webp');
  previousWebpPath ||= getGeneratedAnimatedWebp(srcPath);
  const collides = await hasCompetingSource(srcPath);
  if (collides) {
    forgetGeneratedAnimatedWebp(srcPath);
    Logger.log(
      'WARN',
      `同名の画像があるため APNG の WebP 生成を省略: ${srcPath}`
    );
    return null;
  }

  if (
    previousWebpPath !== webpPath &&
    (await fs.stat(webpPath).catch(() => null))
  ) {
    Logger.log('WARN', `所有していない WebP 出力を保持: ${webpPath}`);
    return null;
  }

  const tempPath = path.join(
    path.dirname(webpPath),
    `.${path.basename(webpPath, '.webp')}.${randomUUID()}.webp`
  );
  let accepted = false;
  try {
    await execFileAsync('python3', [helperPath, srcPath, tempPath], {
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    });
    const candidate = await fs.stat(tempPath).catch(() => null);
    const metadata = candidate ? await sharp(tempPath).metadata() : null;
    if (
      candidate &&
      candidate.size < (await fs.stat(srcPath)).size &&
      metadata.format === 'webp' &&
      metadata.pages > 1
    ) {
      await fs.rename(tempPath, webpPath);
      accepted = true;
      generatedAnimatedWebps.set(srcPath, webpPath);
      Logger.log('INFO', `アニメーション WebP を生成しました: ${webpPath}`);
      return webpPath;
    }
    Logger.log('INFO', `APNG より小さい WebP が無いため原本を保持: ${srcPath}`);
  } catch (error) {
    Logger.log(
      'WARN',
      `APNG の WebP 変換を省略し、原本を保持: ${srcPath} (${error.message})`
    );
  } finally {
    if (!accepted && previousWebpPath === webpPath) {
      await fs.unlink(webpPath).catch(() => {});
      forgetGeneratedAnimatedWebp(srcPath);
    }
    await fs.unlink(tempPath).catch(() => {});
  }
  return null;
}
