"""Generates the PWA icons in src/client/public/ with the standard library only (no image package).

    python3 scripts/make-icons.py

An orange square with a white plate (ring) on it. 'maskable' keeps the plate well inside the safe
zone (the middle 80%) because Android may crop the icon to a circle or squircle.
"""
import os
import struct
import zlib

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'src', 'client', 'public')
ORANGE = (0xF0, 0x66, 0x2A)  # the app's accent (--accent in styles.css)
WHITE = (0xFF, 0xFF, 0xFF)


def png(size, plate):
    """RGB PNG: orange background, white ring of outer radius `plate` * size, 3x3 supersampled."""
    outer, inner, dot = plate * size, plate * size * 0.72, plate * size * 0.30
    c = size / 2
    rows = []
    for y in range(size):
        row = bytearray([0])  # filter type 0
        for x in range(size):
            hits = 0
            for sy in range(3):
                for sx in range(3):
                    d = ((x + (sx + 0.5) / 3 - c) ** 2 + (y + (sy + 0.5) / 3 - c) ** 2) ** 0.5
                    hits += (inner <= d <= outer) or d <= dot
            t = hits / 9
            row += bytes(round(ORANGE[i] * (1 - t) + WHITE[i] * t) for i in range(3))
        rows.append(bytes(row))
    raw = b''.join(rows)

    def chunk(kind, data):
        body = kind + data
        return struct.pack('>I', len(data)) + body + struct.pack('>I', zlib.crc32(body) & 0xFFFFFFFF)

    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')


FILES = {'icon-192.png': (192, 0.36), 'icon-512.png': (512, 0.36), 'icon-maskable-512.png': (512, 0.30), 'apple-touch-icon.png': (180, 0.34)}

if __name__ == '__main__':
    for name, (size, plate) in FILES.items():
        with open(os.path.join(OUT, name), 'wb') as f:
            f.write(png(size, plate))
        print('wrote', name)
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#f0662a"/>'
        '<circle cx="50" cy="50" r="36" fill="none" stroke="#fff" stroke-width="10"/><circle cx="50" cy="50" r="11" fill="#fff"/></svg>\n'
    )
    with open(os.path.join(OUT, 'icon.svg'), 'w') as f:
        f.write(svg)
    print('wrote icon.svg')
