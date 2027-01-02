"""Firma v8: tarjeta horizontal 480x150 (a 2x: 960x300).
Izquierda: medallón con el logo siempre en movimiento. Derecha: nombre, cargo, filete dorado con un brillo que recorre la línea.
Fondo vino opaco: Gmail en modo oscuro no lo toca."""
from PIL import Image, ImageDraw, ImageFilter
import math
from mkgif import font, rider, CREAM, WINE
from mkhanif import face

W, H = 960, 300
ROSE = (217, 184, 191)
GOLD = (201, 168, 106)
WINE2 = (106, 34, 54)     # medallón, un punto más claro que el fondo
WINE_D = (74, 21, 35)


def spaced(d, x, y, txt, f, fill, sp):
    for c in txt:
        d.text((x, y), c, font=f, fill=fill)
        x += d.textlength(c, font=f) + sp
    return x


def spaced_w(d, txt, f, sp):
    return sum(d.textlength(c, font=f) for c in txt) + sp * (len(txt) - 1)


def logo_frame(kind, t):
    ph = 2 * math.pi * t
    if kind == 'hanif':
        gl = (t - .5) / .3
        f = face(150, CREAM, glint=gl if 0 <= gl <= 1 else None, glint_col=(255, 255, 255))
        pad = 24
        big = Image.new('RGBA', (f.width + 2 * pad, f.height + 2 * pad), (0, 0, 0, 0)); big.alpha_composite(f, (pad, pad))
        big = big.rotate(2.6 * math.sin(ph), resample=Image.BICUBIC, center=(big.width / 2, pad + f.height * .96))
        return big, int(1.5 * math.sin(2 * ph))
    a = rider.getchannel('A'); cr = Image.new('RGBA', rider.size, CREAM + (255,)); cr.putalpha(a)
    cr = cr.resize((170, int(170 * cr.height / cr.width)), Image.LANCZOS)
    pad = 24
    big = Image.new('RGBA', (cr.width + 2 * pad, cr.height + 2 * pad), (0, 0, 0, 0)); big.alpha_composite(cr, (pad, pad))
    big = big.rotate(4 * math.sin(ph), resample=Image.BICUBIC, center=(big.width * .45, pad + cr.height * .95))
    return big, int(2 * math.sin(2 * ph))


def build(kind, name, role, tag, n=40):
    nf, rf, tf = font(500, 46), font(500, 17), font(400, 19)
    # fondo fijo
    base = Image.new('RGBA', (W, H), WINE + (255,))
    d0 = ImageDraw.Draw(base)
    cx, cy, R = 150, 150, 112
    # halo suave + medallón + aro dorado fino
    halo = Image.new('RGBA', (W, H), (0, 0, 0, 0)); ImageDraw.Draw(halo).ellipse((cx - R - 14, cy - R - 14, cx + R + 14, cy + R + 14), fill=WINE_D + (255,))
    base.alpha_composite(halo.filter(ImageFilter.GaussianBlur(10)))
    d0.ellipse((cx - R, cy - R, cx + R, cy + R), fill=WINE2 + (255,))
    d0.ellipse((cx - R, cy - R, cx + R, cy + R), outline=GOLD + (255,), width=2)
    # línea vertical dorada
    d0.line((318, 62, 318, 238), fill=GOLD + (160,), width=2)
    # texto
    x0 = 352
    has_tag = bool(tag)
    ny = 78 if has_tag else 96
    spaced(d0, x0, ny, name, nf, CREAM, 9 if len(name) < 12 else 6)
    spaced(d0, x0 + 2, ny + 70, role, rf, ROSE, 5)
    rule_y = ny + 112
    if has_tag:
        spaced(d0, x0 + 2, rule_y + 18, tag, tf, CREAM + (210,), 3)
    frames = []
    for i in range(n):
        t = i / n
        im = base.copy()
        d = ImageDraw.Draw(im)
        # filete dorado con un brillo que lo recorre
        L = 96
        d.line((x0 + 2, rule_y, x0 + 2 + L, rule_y), fill=GOLD + (255,), width=2)
        gx = x0 + 2 + (L + 60) * ((t * 1.6) % 1.6) - 30
        for k in range(-14, 15):
            xx = gx + k
            if x0 + 2 <= xx <= x0 + 2 + L:
                a = int(255 * (1 - abs(k) / 15))
                d.line((xx, rule_y - 1, xx, rule_y + 1), fill=(255, 240, 205, a))
        lg, dy = logo_frame(kind, t)
        # recorte al medallón
        layer = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        layer.alpha_composite(lg, (cx - lg.width // 2, cy - lg.height // 2 + dy + (6 if kind == 'hanif' else 0)))
        mask = Image.new('L', (W, H), 0); ImageDraw.Draw(mask).ellipse((cx - R + 3, cy - R + 3, cx + R - 3, cy + R - 3), fill=255)
        layer.putalpha(Image.composite(layer.getchannel('A'), Image.new('L', (W, H), 0), mask))
        im.alpha_composite(layer)
        frames.append(im.convert('RGB'))
    pal = frames[0].quantize(colors=48, method=Image.MEDIANCUT)
    p_ = pal.getpalette()
    for i in range(len(p_) // 3):
        if all(abs(p_[i * 3 + c] - WINE[c]) <= 6 for c in range(3)): p_[i * 3:i * 3 + 3] = list(WINE)
    pal.putpalette(p_)
    q = [f.quantize(palette=pal, dither=Image.Dither.NONE) for f in frames]
    q[0].save(f'head-{kind}.gif', save_all=True, append_images=q[1:], duration=95, loop=0, optimize=True, disposal=1)
    frames[n // 3].save(f'head-{kind}.png')


if __name__ == '__main__':
    build('santoro', 'VINCENTORO', 'HANIF HAWLADER · FUNDADOR', 'Elegancia, hecha a mano.')
    build('hanif', 'HANIF HAWLADER', 'FUNDADOR DE VINCENTORO', '')
