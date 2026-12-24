import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildCss } from '../../tasks/css/buildCss.js';
import { makeTmpDir, exists } from './helpers.js';

test('buildCssはCSSとソースマップを出力し、_index.scss は書き換えない', async (t) => {
  const dir = await makeTmpDir(t);
  const src = path.join(dir, 'source/scss');
  const modules = path.join(src, 'modules');
  const dist = path.join(dir, 'dist');
  await fs.mkdir(modules, { recursive: true });
  await fs.writeFile(path.join(src, 'style.scss'), '@use "./modules";\n');
  await fs.writeFile(
    path.join(modules, '_a.scss'),
    '.module-a { color: red; }\n'
  );
  await fs.writeFile(
    path.join(modules, '_b.scss'),
    '.module-b { color: blue; }\n'
  );
  // 旧版の生成ヘッダが残っていて、並びが逆で、未登録のファイルもある一覧
  const index = path.join(modules, '_index.scss');
  const indexBody = '// modules styles\n\n@forward "b";\n@forward "a";\n';
  await fs.writeFile(index, indexBody);
  await fs.writeFile(path.join(modules, '_c.scss'), '.module-c { top: 0; }\n');

  await buildCss({
    paths: { src, dist },
    options: { sourceMap: false, minify: false },
  });

  const cssPath = path.join(dist, 'style.css');
  const css = await fs.readFile(cssPath, 'utf8');
  assert.match(css, /\.module-b[\s\S]*\.module-a/);
  assert.doesNotMatch(css, /\.module-c/);
  assert.equal(await fs.readFile(index, 'utf8'), indexBody);
  assert.equal(await exists(`${cssPath}.map`), false);

  await buildCss({
    paths: { src, dist },
    options: { sourceMap: true, minify: false },
  });
  assert.equal(await exists(`${cssPath}.map`), true);
});
