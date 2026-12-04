"""Encode a smaller lossless animated WebP only when playback and pixels match."""
import argparse
import io
import struct
import zlib
from pathlib import Path

from PIL import Image, ImageChops


def animation_frames(data, image):
    # Decode each updated rectangle as SOURCE. Applying OVER ourselves keeps
    # translucent edges correct even on Pillow versions that blend alpha as a mask.
    png = bytearray(data)
    controls = []
    offset = 8
    while offset < len(png):
        if len(png) - offset < 12:
            raise ValueError("PNGチャンクのヘッダーが途中で切れています")
        length, kind = struct.unpack_from(">I4s", png, offset)
        start = offset + 8
        end = start + length
        if end + 4 > len(png):
            raise ValueError("PNGチャンクが途中で切れています")
        if kind in (b"cICP", b"mDCv", b"cLLi"):
            raise ValueError("このPNGの色・輝度情報はWebPで引き継げません")
        if kind == b"fcTL":
            if length != 26 or zlib.crc32(png[start - 4:end]) != struct.unpack_from(">I", png, end)[0]:
                raise ValueError("APNGのフレーム情報が不正です")
            _, width, height, x, y, num, den, dispose, blend = struct.unpack_from(">5I2H2B", png, start)
            delay, remainder = divmod(1000 * num, den or 100)
            if remainder or not 0 < delay < 2**24:
                raise ValueError("WebPでこのフレームの表示時間を正確に表せません")
            if not (0 < width <= image.width - x and 0 < height <= image.height - y
                    and dispose in (0, 1, 2) and blend in (0, 1)):
                raise ValueError("APNGのフレーム範囲または描画条件が不正です")
            controls.append(((x, y, x + width, y + height), delay, dispose, blend))
            png[end - 2:end] = b"\0\0"
            struct.pack_into(">I", png, end, zlib.crc32(png[start - 4:end]))
        offset = end + 4
    if len(controls) != image.n_frames:
        raise ValueError("APNGのフレーム数が一致しません")

    frames = []
    durations = []
    canvas = Image.new("RGBA", image.size)
    with Image.open(io.BytesIO(png)) as patches:
        for index, (box, delay, dispose, blend) in enumerate(controls):
            patches.seek(index)
            patch = patches.convert("RGBA").crop(box)
            frame = canvas.copy()
            if blend:
                frame.alpha_composite(patch, box[:2])
            else:
                frame.paste(patch, box[:2])
            frames.append(frame)
            durations.append(delay)
            if dispose == 0:
                canvas = frame
            elif dispose == 1:
                canvas = frame.copy()
                canvas.paste((0, 0, 0, 0), box)
            # PREVIOUS restores the existing canvas.
    return frames, durations


def encode_animation(data, image, encoded):
    if image.format != "PNG" or image.n_frames < 2 or image.info.get("default_image"):
        raise ValueError("複数フレームのAPNGを指定してください。別ポスター付きのAPNGは元形式を使用します")
    loop = image.info["loop"]
    if not 0 <= loop <= 65535:
        raise ValueError("WebPでこのループ回数を表せません")
    if image.getexif().get(274, 1) != 1:
        raise ValueError("回転・反転指定付きのAPNGは元形式を使用します")
    icc = image.info.get("icc_profile")
    if not icc and "srgb" not in image.info and ("gamma" in image.info or "chromaticity" in image.info):
        raise ValueError("色管理の指定を引き継げないAPNGは元形式を使用します")

    if icc and image.mode in {"1", "L", "LA"}:
        raise ValueError("グレースケール用プロファイルはRGBのWebPに適用できません")

    frames, durations = animation_frames(data, image)
    frames[0].save(encoded, "WEBP", save_all=True, append_images=frames[1:],
                   lossless=True, quality=85, method=5, duration=durations,
                   loop=loop, icc_profile=icc or b"")
    encoded.seek(0)
    with Image.open(encoded) as candidate:
        if (candidate.n_frames != len(frames) or candidate.info.get("loop") != loop
                or candidate.size != image.size or candidate.info.get("icc_profile") != icc):
            raise ValueError("WebPの寸法・フレーム数・ループ・色プロファイルが元と一致しません")
        for index, expected in enumerate(frames):
            candidate.seek(index)
            actual = candidate.convert("RGBA")
            alpha = expected.getchannel("A")
            # RGB in fully transparent pixels is unspecified by the WebP encoder.
            colors = ImageChops.difference(expected.convert("RGB"), actual.convert("RGB"))
            colors.paste((0, 0, 0), mask=alpha.point([255] + [0] * 255))
            alpha_difference = ImageChops.difference(alpha, actual.getchannel("A"))
            if candidate.info["duration"] != durations[index] or alpha_difference.getbbox() or colors.getbbox():
                raise ValueError(f"WebPの{index + 1}コマ目の表示内容または表示時間が一致しません")


def write_smaller_animation(source, target):
    if target.suffix.lower() != ".webp":
        raise ValueError("出力ファイルには .webp を指定してください")
    if target.exists():
        raise FileExistsError(target)
    data = source.read_bytes()
    if len(data) < 25 or not data.startswith(b"\x89PNG\r\n\x1a\n") or data[24] > 8:
        raise ValueError("8bit以下のAPNGを指定してください")
    encoded = io.BytesIO()
    with Image.open(io.BytesIO(data)) as image:
        encode_animation(data, image, encoded)
    size = encoded.getbuffer().nbytes
    original_size = len(data)
    if size >= original_size:
        print(f"{source}: 元APNGと同じか大きいためWebPを出力しません")
        return
    with target.open("xb") as output:
        try:
            output.write(encoded.getbuffer())
            output.flush()
        except BaseException:
            output.close()
            target.unlink()
            raise
    print(f"{source} ({original_size:,} B) → {target} ({size:,} B)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    args = parser.parse_args()
    try:
        write_smaller_animation(args.source, args.target)
    except (OSError, ValueError, struct.error) as exc:
        parser.exit(1, f"{exc}\n")
