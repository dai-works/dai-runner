import fs from 'node:fs/promises';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// libvips/pngload は APNG の先頭フレームだけを返すため、sharp に渡す前に acTL を確認する。
export async function isAnimatedPng(filePath) {
  const file = await fs.open(filePath, 'r');
  try {
    const header = Buffer.alloc(8);
    if ((await file.read(header, 0, 8, 0)).bytesRead !== 8) return false;
    if (!header.equals(PNG_SIGNATURE)) return false;

    let offset = 8;
    const chunk = Buffer.alloc(8);
    const size = (await file.stat()).size;
    while (offset + 12 <= size) {
      if ((await file.read(chunk, 0, 8, offset)).bytesRead !== 8) {
        return false;
      }
      const length = chunk.readUInt32BE(0);
      const type = chunk.toString('ascii', 4, 8);
      // acTL が壊れていても静止画像として処理しない。変換ヘルパー側で拒否し原本を残す。
      if (type === 'acTL') return true;
      if (type === 'IDAT' || type === 'IEND') return false;
      if (offset + 12 + length > size) return false;
      offset += 12 + length;
    }
    return false;
  } finally {
    await file.close();
  }
}
