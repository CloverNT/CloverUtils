#!/usr/bin/env python3

from __future__ import annotations

import re
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HEADERS = {
    "windows-x64": ROOT / "native" / "include" / "symbols" / "Windows.x64.hpp",
    "windows-arm64": ROOT / "native" / "include" / "symbols" / "Windows.arm64.hpp",
    "linux-x64": ROOT / "native" / "include" / "symbols" / "Linux.x64.hpp",
    "linux-arm64": ROOT / "native" / "include" / "symbols" / "Linux.arm64.hpp",
    "macos-x64": ROOT / "native" / "include" / "symbols" / "MacOS.x64.hpp",
    "macos-arm64": ROOT / "native" / "include" / "symbols" / "MacOS.arm64.hpp",
}

_DECL = re.compile(r"inline\s+constexpr\s+SignatureView\s+(\w+)\s*=(.*?);", re.DOTALL)
_QUOTED = re.compile(r'"([^"]*)"')


def parse_sigs(header: Path) -> list[tuple[str, str]]:
    text = header.read_text(encoding="utf-8")
    out = []
    for m in _DECL.finditer(text):
        name, body = m.group(1), m.group(2)
        pat = " ".join(_QUOTED.findall(body)).strip()
        if pat:
            out.append((name, pat))
    return out


def compile_pattern(pattern: str) -> re.Pattern[bytes]:
    raw = []
    for tok in pattern.split():
        if tok in ("?", "??"):
            raw.append(b".")
        else:
            raw.append(re.escape(bytes([int(tok, 16)])))
    return re.compile(b"".join(raw), re.DOTALL)


def extract_macho_slice(buf: bytes, base_off: int, path: Path) -> tuple[str, bytes, int]:
    magic, cputype, _, _, ncmds = struct.unpack_from("<IIIII", buf, base_off)
    if magic != 0xFEEDFACF:
        raise RuntimeError(f"{path}: expected 64-bit Mach-O slice (got 0x{magic:08x})")
    if cputype == 0x01000007:
        arch = "x64"
    elif cputype == 0x0100000C:
        arch = "arm64"
    else:
        raise RuntimeError(f"{path}: unsupported Mach-O cputype 0x{cputype:08x}")
    pos = base_off + 32
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from("<II", buf, pos)
        if cmd == 0x19:
            nsects = struct.unpack_from("<I", buf, pos + 64)[0]
            spos = pos + 72
            for _ in range(nsects):
                sname = buf[spos : spos + 16].split(b"\0", 1)[0]
                segname = buf[spos + 16 : spos + 32].split(b"\0", 1)[0]
                if segname == b"__TEXT" and sname == b"__text":
                    addr, size, offset = struct.unpack_from("<QQI", buf, spos + 32)
                    return f"macos-{arch}", buf[base_off + offset : base_off + offset + size], addr
                spos += 80
        pos += cmdsize
    raise RuntimeError(f"{path}: missing __TEXT,__text")


def extract_text_targets(path: Path) -> list[tuple[str, bytes, int]]:
    buf = path.read_bytes()
    if buf[:2] == b"MZ":
        pe_off = struct.unpack_from("<I", buf, 0x3C)[0]
        machine = struct.unpack_from("<H", buf, pe_off + 4)[0]
        nsec = struct.unpack_from("<H", buf, pe_off + 6)[0]
        optsz = struct.unpack_from("<H", buf, pe_off + 20)[0]
        arch = "x64" if machine == 0x8664 else "arm64"
        sec_off = pe_off + 24 + optsz
        for i in range(nsec):
            o = sec_off + i * 40
            name = buf[o : o + 8].rstrip(b"\0")
            if name == b".text":
                vsize, vaddr, rsize, rptr = struct.unpack_from("<IIII", buf, o + 8)
                return [(f"windows-{arch}", buf[rptr : rptr + min(vsize, rsize)], vaddr)]
        raise RuntimeError(f"{path}: missing .text")
    if buf[:4] == b"\x7fELF":
        e_machine = struct.unpack_from("<H", buf, 18)[0]
        e_shoff = struct.unpack_from("<Q", buf, 40)[0]
        e_shentsize = struct.unpack_from("<H", buf, 58)[0]
        e_shnum = struct.unpack_from("<H", buf, 60)[0]
        e_shstrndx = struct.unpack_from("<H", buf, 62)[0]
        arch = "x64" if e_machine == 62 else "arm64"
        shstr_off = struct.unpack_from("<Q", buf, e_shoff + e_shstrndx * e_shentsize + 24)[0]
        shstr_sz = struct.unpack_from("<Q", buf, e_shoff + e_shstrndx * e_shentsize + 32)[0]
        shstr = buf[shstr_off : shstr_off + shstr_sz]
        for i in range(e_shnum):
            o = e_shoff + i * e_shentsize
            sh_name = struct.unpack_from("<I", buf, o)[0]
            end = shstr.find(b"\0", sh_name)
            if shstr[sh_name:end] == b".text":
                sh_addr = struct.unpack_from("<Q", buf, o + 16)[0]
                sh_offset = struct.unpack_from("<Q", buf, o + 24)[0]
                sh_size = struct.unpack_from("<Q", buf, o + 32)[0]
                return [(f"linux-{arch}", buf[sh_offset : sh_offset + sh_size], sh_addr)]
        raise RuntimeError(f"{path}: missing .text")
    if buf[:4] == b"\xcf\xfa\xed\xfe":
        return [extract_macho_slice(buf, 0, path)]
    if buf[:4] == b"\xca\xfe\xba\xbe":
        nfat = struct.unpack_from(">I", buf, 4)[0]
        out: list[tuple[str, bytes, int]] = []
        for i in range(nfat):
            _, _, slice_off, _, _ = struct.unpack_from(">IIIII", buf, 8 + i * 20)
            out.append(extract_macho_slice(buf, slice_off, path))
        return out
    if buf[:4] == b"\xca\xfe\xba\xbf":
        nfat = struct.unpack_from(">I", buf, 4)[0]
        out = []
        for i in range(nfat):
            _, _, slice_off, _, _, _ = struct.unpack_from(">IIQQII", buf, 8 + i * 32)
            out.append(extract_macho_slice(buf, slice_off, path))
        return out
    raise RuntimeError(f"{path}: unsupported binary format")


def main() -> int:
    corpus_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(r"E:\QQNT")
    bins = sorted(p for p in corpus_dir.glob("*/*wrapper*.node") if p.suffix == ".node")
    grouped: dict[str, list[tuple[str, bytes, int]]] = {}
    for b in bins:
        for plat, text, va in extract_text_targets(b):
            grouped.setdefault(plat, []).append((b.parent.name, text, va))

    total_fail = 0
    for plat, header in HEADERS.items():
        sigs = parse_sigs(header)
        samples = grouped.get(plat, [])
        print(f"\n=== {plat} ({len(samples)} binaries) | {header.relative_to(ROOT)} ===")
        hdr = "Signature".ljust(32) + "".join(s[0].split("-")[0].rjust(8) for s in samples) + "  Status"
        print(hdr)
        print("-" * len(hdr))
        for name, pat in sigs:
            rx = compile_pattern(pat)
            counts = []
            for ver, text, _ in samples:
                hits = [m.start() for m in rx.finditer(text)]
                counts.append(len(hits))
            ok = all(c == 1 for c in counts)
            if not ok:
                total_fail += 1
            print(name.ljust(32) + "".join(str(c).rjust(8) for c in counts) + ("  OK" if ok else "  FAIL"))

    print(f"\nVerification finished: {'0 failures' if total_fail == 0 else f'{total_fail} failure(s)'}")
    return 1 if total_fail else 0


if __name__ == "__main__":
    raise SystemExit(main())
