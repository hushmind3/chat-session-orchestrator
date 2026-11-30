"""Generate a tiny source PNG without extra Python dependencies (Tauri CLI builds ICNS)."""
from pathlib import Path
import struct
import zlib

n = 256
rows = []
for y in range(n):
    row = bytearray([0])
    for x in range(n):
        # Four rounded squares on a deep navy background.
        color = (16, 23, 41, 255)
        if 22 <= x < 234 and 22 <= y < 234:
            if 32 <= x < 224 and 32 <= y < 224:
                color = (55, 72, 131, 255)
            for sy in (52, 136):
                for sx in (52, 136):
                    if sx <= x < sx + 68 and sy <= y < sy + 68:
                        color = (176, 192, 252, 255)
        row.extend(color)
    rows.append(bytes(row))

def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)

png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', n,n,8,6,0,0,0)) + chunk(b'IDAT', zlib.compress(b''.join(rows), 9)) + chunk(b'IEND',b'')
target=Path('src-tauri/icons/base.png')
target.parent.mkdir(parents=True,exist_ok=True)
target.write_bytes(png)
print(target)