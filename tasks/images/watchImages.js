/**
 * 開発環境用の画像処理タスク
 * 画像の最適化、リサイズ、変換などを行います
 */

import path from 'path';
import fs from 'fs/promises';
import { optimizeImages } from './optimizeImages.js';
import Logger from '../../utils/Logger.js';
import CacheManager from '../../utils/CacheManager.js';
import { createWatcher } from '../../utils/createWatcher.js';
import {
  forgetGeneratedAnimatedWebp,
  getGeneratedAnimatedWebp,
  hasCompetingSource,
} from './animatedWebp.js';

const IMAGE_RECOVERY_INTERVAL_MS = 30_000;

/**
 * watcher が取りこぼした source を、manifest と全出力との差分判定で回収する
 */
async function recoverMissedImages({ paths, options = {} } = {}) {
  if (!paths?.src || !paths?.dist) {
    throw new Error('paths.srcとpaths.distは必須パラメータです');
  }
  await optimizeImages(paths.src, paths.dist, options);
}

/**
 * 画像ファイルの監視と自動最適化を行うモジュール
 */
function watchImages({
  paths,
  options = {},
  recoveryIntervalMs = IMAGE_RECOVERY_INTERVAL_MS,
} = {}) {
  try {
    if (!paths || !paths.src || !paths.dist) {
      throw new Error('paths.srcとpaths.distは必須パラメータです');
    }

    const srcDir = paths.src;
    const distDir = paths.dist;

    // 画像ファイルの監視を開始
    const watcher = createWatcher(srcDir, {
      extensions: ['.jpg', '.jpeg', '.png', '.apng', '.gif', '.svg', '.webp'],
      label: '画像の',
      awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 },
      onAdd: async (filePath) => {
        Logger.log(
          'INFO',
          `新しい画像ファイルが追加されました: ${path.relative(process.cwd(), filePath)}`
        );
        await optimizeImages(srcDir, distDir, { filePath, ...options });
      },
      onChange: async (filePath) => {
        Logger.log(
          'INFO',
          `画像ファイルが更新されました: ${path.relative(process.cwd(), filePath)}`
        );
        await optimizeImages(srcDir, distDir, { filePath, ...options });
      },
      onUnlink: async (filePath) => {
        Logger.log(
          'INFO',
          `画像ファイルが削除されました: ${path.relative(process.cwd(), filePath)}`
        );

        const relativePath = path.relative(srcDir, filePath);
        const distPath = path.join(distDir, relativePath);
        let generated = null;

        if (options.useCache !== false) {
          const cache = CacheManager.shared();
          await cache.initialize();
          generated = cache.manifest?.files?.[filePath] || null;
          await cache.remove(filePath);
          await cache.save();
        }

        const collides = await hasCompetingSource(filePath);
        const ext = path.extname(filePath).toLowerCase();
        if (!(ext === '.webp' && collides)) {
          await fs.unlink(distPath).catch(() => {});
        }
        // manifest にこの source の生成物として記録された派生だけを削除する。
        // 同名ソースが残るときは、どちらの出力か判別できないので保持する。
        if (!collides) {
          const generatedWebp =
            generated?.webpPath || getGeneratedAnimatedWebp(filePath);
          const fallbackWebp =
            options.useCache === false &&
            ['.jpg', '.jpeg', '.png'].includes(ext)
              ? distPath.replace(/\.[^.]+$/i, '.webp')
              : null;
          const fallbackAvif =
            options.useCache === false &&
            ['.jpg', '.jpeg', '.png', '.webp'].includes(ext)
              ? distPath.replace(/\.[^.]+$/i, '.avif')
              : null;
          const webpPath = distPath.replace(/\.[^.]+$/, '.webp');
          const avifPath = distPath.replace(/\.[^.]+$/, '.avif');
          if (
            (generatedWebp || fallbackWebp) === webpPath &&
            webpPath !== distPath
          ) {
            await fs.rm(webpPath, { force: true });
          }
          if (
            (generated?.avifPath || fallbackAvif) === avifPath &&
            !(await fs
              .stat(filePath.replace(/\.[^.]+$/, '.avif'))
              .catch(() => null))
          ) {
            await fs.rm(avifPath, { force: true });
          }
        }
        forgetGeneratedAnimatedWebp(filePath);
      },
    });

    // chokidar の初期走査完了時と一定間隔で全 source を再走査する。
    // キャッシュ判定が manifest・内容ハッシュ・全出力を照合するため、処理済み画像は軽くスキップされる。
    let recovery = null;
    const runRecovery = () => {
      if (recovery) return recovery;
      recovery = recoverMissedImages({ paths, options })
        .catch((err) => {
          Logger.log(
            'ERROR',
            '画像の取りこぼし回収中にエラーが発生しました:',
            err
          );
        })
        .finally(() => {
          recovery = null;
        });
      return recovery;
    };
    watcher.once('ready', runRecovery);
    const recoveryTimer = setInterval(runRecovery, recoveryIntervalMs);
    recoveryTimer.unref?.();
    const closeWatcher = watcher.close.bind(watcher);
    watcher.close = async () => {
      clearInterval(recoveryTimer);
      if (recovery) await recovery;
      return closeWatcher();
    };

    Logger.log('DEBUG', `画像ファイルの監視を開始しました: ${srcDir}`);
    return watcher; // 監視オブジェクトを返して、必要に応じて停止できるようにする
  } catch (err) {
    Logger.log('ERROR', '画像の監視中にエラーが発生しました:', err);
    throw err;
  }
}

// スクリプトが直接実行された場合に実行
if (import.meta.url === `file://${process.argv[1]}`) {
  watchImages();
}

export { IMAGE_RECOVERY_INTERVAL_MS, recoverMissedImages, watchImages };

export default watchImages;
