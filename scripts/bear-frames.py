"""柒豆熊动画帧校准：把 GPT 出的逐帧拼图，处理成能接在桌宠静止图上的逐帧 PNG。

只在开发时用，不进程序包。需要 Python 3 和 Pillow（pip install pillow）。

用法：
  python scripts/bear-frames.py 拼图 --grid 4x4 --out 输出文件夹 [--ref desktop/assets/pet.png] [--size 512] [--fps 8]

做的事（顺序固定）：
  1. 按网格切格，从左到右、从上到下是第 1、2、3… 帧。
  2. 去亮边：透明边往里收 1px 再轻羽化，深色桌面上不留一圈白线。
  3. 对位：第 1 帧的宽、高分别缩到和静止图的剪影一样（最多各校正 8%），脚底、中线对到静止图的脚底、中线。
     所有帧用同一组缩放，动作里的伸长、压扁照原样保留。打印首、末帧和静止图剪影的重合度。
  4. 校色：拿第 1 帧和静止图比身体白色的亮暗（10%、90% 两档），每个颜色通道算一条直线，所有帧用同一条，免得帧间闪。
  5. 输出 f01.png、f02.png…（size×size 透明 PNG），外加 对照.png（16 帧排开）和 预览.gif
    （深色、浅色桌面，90 / 180px；静止图停 1 秒，交叉淡入 120ms 进动画，播完淡回静止图）。

GPT 做不到第 1 帧和静止图一模一样，所以接缝由程序交叉淡入淡出盖住，见《柒豆熊IP-设计记录》第 8 节。
"""
import argparse
import os

from PIL import Image, ImageChops, ImageDraw, ImageFilter



def solid_box(im):
    return im.getchannel('A').point(lambda v: 255 if v > 20 else 0).getbbox()


def split(sheet, cols, rows):
    w, h = sheet.size
    return [sheet.crop((round(c * w / cols), round(r * h / rows), round((c + 1) * w / cols), round((r + 1) * h / rows)))
            for r in range(rows) for c in range(cols)]


def defringe(cell):
    """GPT 的拼图边上有一圈淡雾和一道偏灰的半透明边：浅色桌面上像描了灰线，深色桌面上像白边。
    做法：把半透明边收窄（淡雾去掉），再把边上那圈像素的颜色换成身体边缘的颜色。"""
    a = cell.getchannel('A')
    inner = a.filter(ImageFilter.MinFilter(5))
    px = cell.load()
    w, h = cell.size
    # 身体边缘的颜色：完全不透明、但离边只有一两像素的那一圈
    ring = [px[x, y][:3] for y in range(h) for x in range(w) if a.getpixel((x, y)) >= 224 and inner.getpixel((x, y)) < 224]
    edge = tuple(sum(p[i] for p in ring) // max(1, len(ring)) for i in range(3)) if ring else (226, 219, 217)
    out = cell.copy()
    o = out.load()
    for y in range(h):
        for x in range(w):
            r, g, b, al = o[x, y]
            # 全透明的像素也要换成边缘色：GPT 图里透明处常存着黑色，缩放时会渗进边上，变成一圈深色描边。
            if al < 224:
                r, g, b = (max(r, edge[0]), max(g, edge[1]), max(b, edge[2]))
            o[x, y] = (r, g, b, max(0, min(255, round((al - 48) * 255 / 160))))
    out.putalpha(out.getchannel('A').filter(ImageFilter.GaussianBlur(0.5)))
    return out


def body_levels(im):
    """身体白色在 10%、90% 两档的每通道亮度；粉口袋、眼鼻不算。"""
    px = im.load()
    w, h = im.size
    chans = ([], [], [])
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            r, g, b, a = px[x, y]
            if a < 250 or r - g > 30 or r + g + b < 360:
                continue
            for i, v in enumerate((r, g, b)):
                chans[i].append(v)
    levels = []
    for c in chans:
        c.sort()
        levels.append((c[int(len(c) * 0.1)], c[int(len(c) * 0.9)]))
    return levels


def color_maps(src, ref):
    maps = []
    for (s_lo, s_hi), (r_lo, r_hi) in zip(body_levels(src), body_levels(ref)):
        k = (r_hi - r_lo) / max(1, s_hi - s_lo)
        maps.append([max(0, min(255, round(r_lo + (v - s_lo) * k))) for v in range(256)])
    return maps


def apply_maps(im, maps):
    r, g, b, a = im.split()
    return Image.merge('RGBA', (r.point(maps[0]), g.point(maps[1]), b.point(maps[2]), a))


MAX_FIT = 0.08  # 宽、高各自最多校正 8%；再多说明 GPT 这一套画走样了，重出比硬拉好


def place(cells, size, still):
    """按静止图的剪影对位：第 1 帧的宽、高分别缩到和静止图一样（GPT 常把动作里的熊画胖一点，
    只按身高对的话，播完淡回静止图时熊会「缩一圈」，用户 11-25 看出来）；脚底对到静止图的脚底，
    中线对到静止图的中线。所有帧用同一组缩放，动作里的伸长、压扁照原样保留。"""
    first, ref = solid_box(cells[0]), solid_box(still)
    ky = (ref[3] - ref[1]) / (first[3] - first[1])
    kx = (ref[2] - ref[0]) / (first[2] - first[0])
    if abs(kx / ky - 1) > MAX_FIT:
        print(f'注意：第 1 帧和静止图宽高比差 {abs(kx / ky - 1):.0%}，超过 {MAX_FIT:.0%}，只校正 {MAX_FIT:.0%}；这一套建议重出。')
        kx = ky * (1 + MAX_FIT if kx > ky else 1 - MAX_FIT)
    cx, rcx = (first[0] + first[2]) / 2, (ref[0] + ref[2]) / 2
    frames = []
    for raw in cells:
        feet = solid_box(raw)[3]
        cell = defringe(raw)
        big = cell.resize((round(cell.size[0] * kx), round(cell.size[1] * ky)), Image.LANCZOS)
        canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
        ox, oy = round(rcx - cx * kx), round(ref[3] - feet * ky)
        # 用 alpha_composite，不用 paste：paste 会把透明画布的黑混进半透明边，变成一圈深色描边。
        canvas.alpha_composite(big, (max(0, ox), max(0, oy)), (max(0, -ox), max(0, -oy)))
        frames.append(canvas)
    print(f'对位：宽 ×{kx:.3f}，高 ×{ky:.3f}（宽高比校正 {kx / ky - 1:+.1%}）')
    return frames


def fit_report(frames, still):
    """首、末帧和静止图剪影的重合度（交并比），检核清单第 3 条用。"""
    def mask(im):
        return im.getchannel('A').point(lambda v: 255 if v > 128 else 0).convert('1')
    ref = mask(still)
    for name, f in (('第 1 帧', frames[0]), ('末帧', frames[-1])):
        m = mask(f)
        inter = ImageChops.logical_and(m, ref).histogram()[255]
        union = ImageChops.logical_or(m, ref).histogram()[255]
        print(f'{name}和静止图剪影重合 {inter / union:.1%}')


def shadow(img):
    """和桌宠一样的浅影，预览用。"""
    s = Image.new('RGBA', img.size, (80, 60, 40, 0))
    s.putalpha(img.getchannel('A').point(lambda v: int(v * 0.22)))
    s = s.filter(ImageFilter.GaussianBlur(max(1, img.size[0] / 45)))
    out = Image.new('RGBA', img.size, (0, 0, 0, 0))
    out.alpha_composite(s, (0, min(6, img.size[0] // 25)))
    out.alpha_composite(img)
    return out


def board(im):
    out = Image.new('RGBA', (760, 300), (236, 238, 242, 255))
    ImageDraw.Draw(out).rectangle((0, 0, 380, 300), fill=(34, 38, 48, 255))
    for x0 in (0, 380):
        x = x0 + 20
        for s in (90, 180):
            out.alpha_composite(shadow(im.resize((s, s), Image.LANCZOS)), (x, 280 - s))
            x += s + 40
    return out.convert('RGB')


def layers(under, under_a, top, top_a):
    """按桌宠的做法叠两层：under 在下、top 在上，各乘自己的不透明度。"""
    def fade(im, a):
        im = im.copy()
        im.putalpha(im.getchannel('A').point(lambda v: round(v * a)))
        return im
    out = fade(under, under_a)
    out.alpha_composite(fade(top, top_a))
    return out


def preview(frames, still, path, fps):
    # 和桌宠一样分两步换层（不对半交叉淡化，那样中间会透出底色、闪一下）：
    # 进——逐帧层先淡进来盖住静止图，再撤静止图；出——先把静止图在底下摆回来，再淡走逐帧层。
    step = round(1000 / fps)
    fade = [(layers(still, 1, frames[0], .5), 40), (layers(still, .5, frames[0], 1), 40)]
    back = [(layers(still, .5, frames[-1], 1), 40), (layers(still, 1, frames[-1], .5), 40)]
    seq = [(still, 1000)] + fade + [(f, step) for f in frames] + back + [(still, 1000)]
    boards = [board(im) for im, _ in seq]
    boards[0].save(path, save_all=True, append_images=boards[1:], duration=[d for _, d in seq], loop=0)


def contact(frames, path):
    cols = 8
    rows = (len(frames) + cols - 1) // cols
    sheet = Image.new('RGBA', (cols * 160, rows * 170), (34, 38, 48, 255))
    for i, f in enumerate(frames):
        sheet.alpha_composite(f.resize((160, 160), Image.LANCZOS), ((i % cols) * 160, (i // cols) * 170))
    sheet.convert('RGB').save(path)


def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument('sheet')
    p.add_argument('--grid', default='4x4', help='列x行，例 4x4、2x4')
    p.add_argument('--out', required=True)
    p.add_argument('--ref', default='desktop/assets/pet.png', help='校色和交叉淡入用的静止图')
    p.add_argument('--size', type=int, default=512)
    p.add_argument('--fps', type=float, default=8)
    args = p.parse_args()

    cols, rows = (int(n) for n in args.grid.lower().split('x'))
    sheet = Image.open(args.sheet).convert('RGBA')
    still = Image.open(args.ref).convert('RGBA').resize((args.size, args.size), Image.LANCZOS)
    frames = place(split(sheet, cols, rows), args.size, still)
    maps = color_maps(frames[0], still)
    frames = [apply_maps(f, maps) for f in frames]
    fit_report(frames, still)

    os.makedirs(args.out, exist_ok=True)
    for i, f in enumerate(frames, 1):
        f.save(os.path.join(args.out, f'f{i:02d}.png'))
    contact(frames, os.path.join(args.out, '对照.png'))
    preview(frames, still, os.path.join(args.out, '预览.gif'), args.fps)
    print(f'{len(frames)} 帧 → {args.out}')


if __name__ == '__main__':
    main()
