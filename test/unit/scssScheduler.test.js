import { test } from 'node:test';
import assert from 'node:assert/strict';
import './helpers.js';
import { createScssScheduler } from '../../tasks/css/scssScheduler.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 記録付きの偽 compile を持つスケジューラを作る
 * @param {Object} [opts]
 * @param {number} [opts.compileMs=0] - compile 1 本にかける時間
 */
function makeScheduler({ compileMs = 0, ...rest } = {}) {
  const mainFiles = new Set(['/src/style.scss', '/src/admin.scss']);
  const log = [];
  const scheduler = createScssScheduler({
    paths: { src: '/src', dist: '/dist' },
    options: {},
    mainFiles,
    compile: async (file) => {
      log.push(`compile:${file}`);
      if (compileMs) await sleep(compileMs);
    },
    debounceMs: 20,
    maxWaitMs: 200,
    ...rest,
  });
  return { scheduler, log, mainFiles };
}

test('パーシャル追加のバーストは全メインのコンパイル 1 回にまとまる', async () => {
  const { scheduler, log } = makeScheduler();
  for (let i = 0; i < 50; i++) {
    scheduler.request({ all: true });
  }
  await sleep(60);
  await scheduler.flush();
  assert.deepEqual(log, ['compile:/src/style.scss', 'compile:/src/admin.scss']);
  assert.equal(scheduler.runs, 1);
});

test('コンパイル中に届いた依頼は次の 1 回に合流し、重なって走らない', async () => {
  const { scheduler, log } = makeScheduler({ compileMs: 40 });
  scheduler.request({ all: true });
  await sleep(30); // 1 回目が走り始める
  assert.equal(scheduler.running, true);
  // 走っている間に何度も依頼する
  scheduler.request({ all: true });
  scheduler.request({ files: ['/src/style.scss'] });
  scheduler.request({ all: true });
  assert.equal(scheduler.coalesced, 3);
  await scheduler.flush();
  // 1 回目（all）→ 2 回目（all）の 2 回だけ。3 回目は無い
  assert.deepEqual(log, [
    'compile:/src/style.scss',
    'compile:/src/admin.scss',
    'compile:/src/style.scss',
    'compile:/src/admin.scss',
  ]);
  assert.equal(scheduler.runs, 2);
});

test('メインファイル個別の依頼は重複を除いてまとめ、全体の依頼があれば全体に吸収される', async () => {
  const { scheduler, log } = makeScheduler();
  scheduler.request({ files: ['/src/style.scss'] });
  scheduler.request({ files: ['/src/style.scss'] });
  await scheduler.flush();
  assert.deepEqual(log, ['compile:/src/style.scss']);

  log.length = 0;
  scheduler.request({ files: ['/src/style.scss'] });
  scheduler.request({ all: true });
  await scheduler.flush();
  assert.deepEqual(log, ['compile:/src/style.scss', 'compile:/src/admin.scss']);
});

test('依頼が途切れなくても maxWaitMs を超えたら一度は走る', async () => {
  let ticker = null;
  let ranAt = null;
  const start = Date.now();
  const scheduler = createScssScheduler({
    paths: {},
    mainFiles: new Set(['/src/style.scss']),
    compile: async () => {
      // 走った瞬間に依頼を止める（2 回目が混ざらないように）
      ranAt ??= Date.now();
      clearInterval(ticker);
    },
    debounceMs: 20,
    maxWaitMs: 100,
  });
  // 10ms ごとに依頼し続ける（debounce だけなら静かにならず永遠に走らない）
  ticker = setInterval(() => scheduler.request({ all: true }), 10);
  while (ranAt === null && Date.now() - start < 2000) {
    await sleep(5);
  }
  clearInterval(ticker);
  await scheduler.flush();
  assert.notEqual(ranAt, null, '2 秒待っても走らなかった');
  const elapsed = ranAt - start;
  assert.ok(elapsed >= 20, `${elapsed}ms で走った（debounce を待っていない）`);
  assert.ok(
    elapsed < 1000,
    `${elapsed}ms かかった（maxWaitMs が効いていない）`
  );
});

test('削除されたメインファイルは保留中でもコンパイルしない', async () => {
  const { scheduler, log, mainFiles } = makeScheduler();
  scheduler.request({ files: ['/src/admin.scss'] });
  mainFiles.delete('/src/admin.scss');
  scheduler.forget('/src/admin.scss');
  scheduler.request({ files: ['/src/style.scss'] });
  await scheduler.flush();
  assert.deepEqual(log, ['compile:/src/style.scss']);
});

test('compile が例外を投げても監視は続き、次の依頼を処理できる', async () => {
  const mainFiles = new Set(['/src/style.scss']);
  let fail = true;
  const log = [];
  const scheduler = createScssScheduler({
    paths: {},
    mainFiles,
    compile: async (file) => {
      if (fail) throw new Error('boom');
      log.push(file);
    },
    debounceMs: 5,
  });
  scheduler.request({ all: true });
  await scheduler.flush();
  fail = false;
  scheduler.request({ all: true });
  await scheduler.flush();
  assert.deepEqual(log, ['/src/style.scss']);
});
