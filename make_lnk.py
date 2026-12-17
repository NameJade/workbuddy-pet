# -*- coding: utf-8 -*-
"""Generate a minimal MS-SHLLINK (.lnk) shortcut by hand (no COM)."""
import struct, os

def u16(v): return struct.pack('<H', v)
def u32(v): return struct.pack('<I', v)

def guid_bytes():
    # LinkCLSID {00021401-0000-0000-C000-000000000046}
    return struct.pack('<HHHHBB', 0x0001, 0x0002, 0x0000, 0xC000, 0x00, 0x00) + b'\x46' * 0 + struct.pack('>Q', 0xC000000000000046)[1:]

# simpler: hardcode the 16-byte GUID in little-endian order
GUID = bytes.fromhex('0114020000000000c000000000000046')

USERPROFILE = os.environ['USERPROFILE']
PET = os.path.join(USERPROFILE, r'WorkBuddy\2026-12-14-18-51-33\wb-pet')
TARGET = os.path.join(PET, r'runtime\electron.exe')
ARGS = '"' + os.path.join(PET, 'app') + '"'
WORKDIR = PET
ICON = r'D:\Program Files\WorkBuddy\versions\5.13.1\WorkBuddy-app.exe,0'
if not os.path.exists(ICON.split(',')[0]):
    ICON = os.path.join(PET, r'runtime\electron.exe,0')
REL = r'runtime\electron.exe'  # 相对于 WorkingDirectory（PET）
OUT = os.path.join(USERPROFILE, 'Desktop', 'WorkBuddy桌宠.lnk')

LINK_FLAGS = 0x2 | 0x8 | 0x10 | 0x20 | 0x40 | 0x80  # LinkInfo|RelPath|WorkDir|Args|Icon|Unicode
FILE_ATTRS = 0x20  # archive

# ---- header (76 bytes) ----
hdr = u32(0x4C) + GUID + u32(LINK_FLAGS) + u32(FILE_ATTRS)
hdr += b'\x00' * 8 * 3          # creation / access / write times
hdr += u32(0) + u32(0)          # file size + reserved
hdr += u32(0)                   # icon index
hdr += u32(1)                   # show command: SW_SHOWNORMAL
hdr += u16(0) + u16(0) + u32(0)  # hotkey + reserved
assert len(hdr) == 76, len(hdr)

# ---- LinkInfo (ANSI, system codepage = GBK here) ----
base_path = TARGET.encode('gbk') + b'\x00'
vol_id = u32(0x10) + u32(3) + u32(0) + u32(0x10)  # size, fixed drive, serial, empty label
li_hdr = 0x1C
li_body = vol_id + base_path + b'\x00'  # base path + empty common suffix
li_size = 0x1C + len(li_body)  # LinkInfoSize 含 size 字段本身（实测规范）
link_info = u32(li_size) + u32(li_hdr) + u32(0x1) + u32(li_hdr) + u32(li_hdr + len(vol_id)) + u32(0) + u32(li_hdr + len(vol_id) + len(base_path)) + li_body

# ---- StringData (UTF-16LE, char count includes terminator) ----
def sdata(s):
    w = s.encode('utf-16-le')
    return u16(len(s) + 1) + w + b'\x00\x00'

strings = sdata(REL) + sdata(WORKDIR) + sdata(ARGS) + sdata(ICON)

lnk = hdr + link_info + strings
with open(OUT, 'wb') as f:
    f.write(lnk)
print('written', OUT, len(lnk), 'bytes; icon:', ICON, '; exists:', os.path.exists(TARGET))
