"""Rasterise the brand mark to PNG with signed-distance anti-aliasing (stdlib only).

Outputs:
  src-tauri/icons/source.png  1024px app icon (feed to `npx tauri icon`)
  src-tauri/icons/tray.png    44px template icon for the macOS menu bar
"""
import math, struct, zlib, os

def png(path, w, h, px):
    raw = b''.join(b'\x00' + bytes(px[y * w * 4:(y + 1) * w * 4]) for y in range(h))
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    data = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')
    open(path, 'wb').write(data)

def sd_round_rect(x, y, cx, cy, hw, hh, r):
    qx, qy = abs(x - cx) - hw + r, abs(y - cy) - hh + r
    return math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - r

def cov(d, aa): return max(0.0, min(1.0, 0.5 - d / aa))

def render(size, layers):
    px = bytearray(size * size * 4)
    for y in range(size):
        for x in range(size):
            fx, fy = (x + 0.5) / size, (y + 0.5) / size
            r = g = b = a = 0.0
            for fn, col in layers:
                c = fn(fx, fy) * col[3]
                if c <= 0: continue
                # "over" compositing
                na = c + a * (1 - c)
                r = (col[0] * c + r * a * (1 - c)) / na
                g = (col[1] * c + g * a * (1 - c)) / na
                b = (col[2] * c + b * a * (1 - c)) / na
                a = na
            i = (y * size + x) * 4
            px[i:i + 4] = bytes([int(r), int(g), int(b), int(a * 255)])
    return px

BG, INK, SIG = (12, 11, 10, 1), (236, 230, 218, 1), (255, 95, 31, 1)

def mark(aa, scale=1.0, bg=True, ink=INK, sig=SIG):
    s = scale
    L = []
    if bg:
        L.append((lambda x, y: cov(sd_round_rect(x, y, .5, .5, .402, .402, .177), aa), BG))
    frame = lambda x, y: cov(abs(sd_round_rect(x, y, .5, .5, .30 * s, .30 * s, .015)) - .012 * s, aa)
    L.append((frame, ink))
    capsule = lambda cx, top, bot, w: (lambda x, y: cov(sd_round_rect(x, y, cx, (top + bot) / 2, w, (bot - top) / 2 + w, w), aa))
    L.append((lambda x, y: cov(math.hypot(x - (.5 - .16 * s), y - .5) - .035 * s, aa), ink))
    L.append((capsule(.5, .5 - .16 * s, .5 + .16 * s, .028 * s), sig))
    L.append((capsule(.5 + .16 * s, .5 - .08 * s, .5 + .08 * s, .028 * s), ink))
    return L

os.makedirs('src-tauri/icons', exist_ok=True)
png('src-tauri/icons/source.png', 1024, 1024, render(1024, mark(1.5 / 1024, scale=0.8)))
black = (0, 0, 0, 1)
png('src-tauri/icons/tray.png', 44, 44, render(44, mark(1.2 / 44, scale=1.45, bg=False, ink=black, sig=black)))
print('icons written')
