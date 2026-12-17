# 打包 wb-pet-share 为 zip。
# 用法：
#   python package_share.py            # 版本号末位 +1，写入 version.txt 后打包
#   python package_share.py 1.0.1      # 用指定版本号打包（同时写入 version.txt）
# 规则：每次打包版本号必须变动，否则同事端不会触发自动升级。
import os
import sys
import zipfile

ROOT = os.path.dirname(os.path.abspath(__file__))
SHARE = os.path.join(ROOT, "wb-pet-share")
VER_FILE = os.path.join(SHARE, "version.txt")


def bump(cur: str) -> str:
    parts = cur.split(".")
    while len(parts) < 3:
        parts.append("0")
    parts[-1] = str(int(parts[-1]) + 1)
    return ".".join(parts)


cur = ""
if os.path.exists(VER_FILE):
    cur = open(VER_FILE, encoding="utf-8").read().strip()
ver = sys.argv[1].strip() if len(sys.argv) > 1 else bump(cur or "1.0.0")
with open(VER_FILE, "w", encoding="utf-8", newline="") as f:
    f.write(ver)

out = os.path.join(ROOT, f"wb-pet-share-{ver}.zip")
skip_ext = (".log",)
skip_names = (".DS_Store", "Thumbs.db")
count = 0
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for base, dirs, files in os.walk(SHARE):
        dirs[:] = sorted(d for d in dirs if d != "__pycache__")
        for fn in sorted(files):
            if fn.lower().endswith(skip_ext) or fn in skip_names or fn.startswith("_vercheck"):
                continue
            p = os.path.join(base, fn)
            # zip 内不再套一层 wb-pet-share：解压后直接就是程序文件，
            # Windows 默认解压会按压缩包名建一个文件夹（wb-pet-share-<ver>\），不会出现双层目录
            arc = os.path.relpath(p, SHARE)
            # 统一用 / 作为路径分隔符（zip 规范）
            arc = arc.replace("\\", "/")
            z.write(p, arc)
            count += 1

size_mb = os.path.getsize(out) / 1048576
print(f"version={ver} files={count} size={size_mb:.1f}MB -> {out}")
