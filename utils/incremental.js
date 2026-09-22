/**
 * 開発サーバー起動時の差分判定
 *
 * `npm run dev` は毎回 CSS / JS を消して作り直していた。source も設定も変わっていなければ
 * 成果物は同じになるので、次の条件がすべて揃う時だけクリーンアップとビルドを飛ばす：
 *
 *   1. 前回ビルドの記録（.dai-runner/last-build.json）があり、そのオプションのハッシュと
 *      dai-runner のバージョンが今回と一致する（minify / sourceMap の切り替えや更新を検知）
 *   2. エントリから導出した「あるべき成果物」（entry.css と、sourceMap 時は .map）が
 *      すべて存在し、dist にそれ以外の同種ファイルが無い（削除したエントリの残骸を検知）
 *   3. source のファイル集合・内容と設定ファイルが前回の記録と一致する
 *      （削除や、更新日時を保持したコピーも検知する）
 *   4. 成果物の最古の更新時刻が、source 配下すべて・設定の最新更新時刻より新しい
 *
 * 判定は保守的で、迷ったら「作り直す」側に倒す。本番ビルドでは使わない。
 */

import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { glob } from 'glob';
import { toPosix } from './paths.js';
import { DEFAULTS } from './defaults.js';

const STAMP_PATH = '.dai-runner/last-build.json';

function optionsHash(options) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(options, Object.keys(options).sort()))
    .digest('hex');
}

async function statOrNull(filePath) {
  try {
    return await fs.stat(filePath);
  } catch {
    return null;
  }
}

/** ファイル集合・内容・設定を記録する。読み取りが不確実なら再ビルドする。 */
async function inputsState(paths, extensions, cwd) {
  if (!paths?.src || !paths?.dist) return null;
  try {
    const src = path.resolve(cwd, paths.src);
    const files = (await glob('**/*', { cwd: src, nodir: true, dot: false }))
      .filter((file) => extensions.includes(path.extname(file).toLowerCase()))
      .sort();
    const hash = crypto.createHash('sha256');
    // 入出力先の切替を、同名・同内容ファイルの集合と区別する。
    hash.update(JSON.stringify([src, path.resolve(cwd, paths.dist)]));
    let newest = 0;
    const record = async (label, file) => {
      const content = await fs.readFile(file);
      const stat = await fs.stat(file);
      hash.update(JSON.stringify(label));
      hash.update(crypto.createHash('sha256').update(content).digest());
      newest = Math.max(newest, stat.mtimeMs);
    };
    for (const file of files) {
      await record(`source:${toPosix(file)}`, path.join(src, file));
    }
    for (const name of ['dai-runner.config.js', 'dai-runner.config.local.js']) {
      try {
        await record(`config:${name}`, path.join(cwd, name));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        hash.update(JSON.stringify(`missing:${name}`));
      }
    }
    return { hash: hash.digest('hex'), newest };
  } catch {
    // 走査中の削除・アクセス失敗を「変更なし」にしない。
    return null;
  }
}

const CSS_INPUTS = ['.scss', '.sass', '.css'];
const JS_INPUTS = ['.js', '.mjs', '.cjs', '.json'];

/** 成果物の集合が「期待どおり」か確認し、最古の mtime を返す（欠け・余分があれば null） */
async function outputsState(distDir, expected, extension) {
  const pattern = toPosix(path.join(distDir, '**', `*${extension}`));
  const actual = (await glob(pattern, { nodir: true })).map((file) =>
    toPosix(path.relative(distDir, file))
  );
  const expectedSet = new Set(expected.map(toPosix));
  if (actual.length !== expectedSet.size) return null;
  if (actual.some((file) => !expectedSet.has(file))) return null;

  let oldest = null;
  for (const file of expected) {
    const stat = await statOrNull(path.join(distDir, file));
    if (!stat) return null;
    if (oldest === null || stat.mtimeMs < oldest) oldest = stat.mtimeMs;
  }
  return oldest;
}

async function readStamp(cwd) {
  try {
    return JSON.parse(await fs.readFile(path.join(cwd, STAMP_PATH), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 直前のビルド内容を記録する（dev / build の両方で呼ぶ）
 * @param {{ css?: object, js?: object }} options - 実際に使った options
 * @param {string} version - dai-runner のバージョン
 * @param {string} [cwd]
 * @param {{ css?: object, js?: object }} [paths] - 検証した入力・出力先
 */
export async function writeBuildStamp(
  options,
  version,
  cwd = process.cwd(),
  paths = {}
) {
  const [css, js] = await Promise.all([
    inputsState(paths.css, CSS_INPUTS, cwd),
    inputsState(paths.js, JS_INPUTS, cwd),
  ]);
  const stamp = {
    version,
    css: optionsHash({ ...DEFAULTS.css, ...(options.css || {}) }),
    js: optionsHash({ ...DEFAULTS.js, ...(options.js || {}) }),
    inputs: { css: css?.hash ?? null, js: js?.hash ?? null },
    at: new Date().toISOString(),
  };
  const stampPath = path.join(cwd, STAMP_PATH);
  await fs.mkdir(path.dirname(stampPath), { recursive: true });
  await fs.writeFile(stampPath, JSON.stringify(stamp, null, 2));
}

/**
 * CSS の成果物が最新か
 * @param {{ src: string, dist: string }} paths
 * @param {object} options - css options（sourceMap を見る）
 * @param {{ version: string, cwd?: string }} context
 */
export async function isCssUpToDate(paths, options, { version, cwd }) {
  const base = cwd || process.cwd();
  const stamp = await readStamp(base);
  const merged = { ...DEFAULTS.css, ...(options || {}) };
  if (
    !stamp ||
    stamp.version !== version ||
    stamp.css !== optionsHash(merged)
  ) {
    return false;
  }

  const entries = await glob(toPosix(path.join(paths.src, '[!_]*.scss')), {
    nodir: true,
  });
  if (entries.length === 0) return false;
  const expected = entries.flatMap((entry) => {
    const name = path.basename(entry).replace(/\.scss$/, '.css');
    return merged.sourceMap ? [name, `${name}.map`] : [name];
  });

  const oldestCss = await outputsState(
    paths.dist,
    expected.filter((f) => f.endsWith('.css')),
    '.css'
  );
  if (oldestCss === null) return false;
  if (merged.sourceMap) {
    const oldestMap = await outputsState(
      paths.dist,
      expected.filter((f) => f.endsWith('.map')),
      '.map'
    );
    if (oldestMap === null) return false;
  }

  const inputs = await inputsState(paths, CSS_INPUTS, base);
  return (
    !!inputs && stamp.inputs?.css === inputs.hash && oldestCss > inputs.newest
  );
}

/**
 * JS の成果物が最新か（bundle モードのみ。非バンドルは常に false＝作り直す）
 */
export async function isJsUpToDate(paths, options, { version, cwd }) {
  const base = cwd || process.cwd();
  const merged = { ...DEFAULTS.js, ...(options || {}) };
  if (!merged.bundle) return false;
  const stamp = await readStamp(base);
  if (!stamp || stamp.version !== version || stamp.js !== optionsHash(merged)) {
    return false;
  }

  const entries = await glob(toPosix(path.join(paths.src, '*.js')), {
    nodir: true,
  });
  if (entries.length === 0) return false;
  const names = entries.map((entry) => path.basename(entry));
  const oldestJs = await outputsState(paths.dist, names, '.js');
  if (oldestJs === null) return false;
  if (merged.sourceMap) {
    const oldestMap = await outputsState(
      paths.dist,
      names.map((n) => `${n}.map`),
      '.map'
    );
    if (oldestMap === null) return false;
  }

  const inputs = await inputsState(paths, JS_INPUTS, base);
  return (
    !!inputs && stamp.inputs?.js === inputs.hash && oldestJs > inputs.newest
  );
}
