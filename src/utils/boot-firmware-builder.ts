/**
 * Client-side IPO_Boot_Firmware Compiler & Packager
 *
 * Performs genuine ELF32 R_386_32 section relocation and SPI flash assembly
 * directly inside the user's browser from static `boot-firmware-kit` artifacts,
 * matching `tools/build_rom.py` and GNU `ld --defsym ROMSTAGE_BASE=...` bit-for-bit.
 */

export type BootFirmwareSizeUnit = 'B' | 'KiB' | 'MiB';
export type BootFirmwareBIOSSource = 'ipo-bios' | 'standalone' | 'blank' | 'custom';
export type BootFirmwareOutputFormat = 'bin' | 'zip' | 'tar.gz';

export interface BootFirmwareKitManifest {
  version: number;
  romstage_base: number;
  romstage_base_hex: string;
  romstage_bin_size: number;
  default_bios: string;
  limits: {
    min_with_romstage: number;
    min_standalone: number;
    max_browser_bytes: number;
    align_bytes: number;
    bank_fw_max: number;
    ext_fw_max: number;
  };
  files: Record<string, { size: number; sha256: string }>;
}

export interface BootFirmwareKitAssets {
  manifest: BootFirmwareKitManifest;
  romstageElf: Uint8Array;
  initBin: Uint8Array;
  resetBin: Uint8Array;
  payloadBin: Uint8Array;
  defaultBIOSBin?: Uint8Array;
}

export interface RelocatedRomstage {
  binary: Uint8Array;
  oldBase: number;
  newBase: number;
  relocCount: number;
  sectionCount: number;
}

export interface BuildBootFirmwareOptions {
  flashSizeBytes: number;
  includeRomstage: boolean;
  biosSource: BootFirmwareBIOSSource;
  customBIOSBytes?: Uint8Array | null;
  outputFormat: BootFirmwareOutputFormat;
}

export interface BuiltBootFirmwareResult {
  romBytes: Uint8Array;
  downloadBytes: Uint8Array;
  fileName: string;
  mimeType: string;
  romSha256: string;
  downloadSha256: string;
  flashSizeBytes: number;
  romstageBase: number | null;
  relocCount: number;
  romstageBytes: number;
  biosBytes: number;
  compileMs: number;
}

export const MIN_WITH_ROMSTAGE = 128 * 1024;
export const MIN_STANDALONE = 64 * 1024;
export const MAX_BROWSER_FLASH_BYTES = 128 * 1024 * 1024;
export const ALIGN_BYTES = 16;
export const BANK_FW_MAX = 57344; // 56 KiB (0xF0000..0xFDFFF)
export const EXT_FW_MAX = 65520;  // Max below reset vector (-16 B)

const MAGIC_IPO_BIOS = asciiBytes('IPO_BIOS\0\0\0\0');
const MAGIC_IPO_BOOT_FIRMWARE = asciiBytes('IPO_BOOT_FW\0');
const MAGIC_IPORST = new Uint8Array([0x49, 0x50, 0x4f, 0x52, 0x53, 0x54, 0x00, 0x00]); // "IPORST\0\0"

function asciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    out[i] = text.charCodeAt(i) & 0xff;
  }
  return out;
}

function bytesEqualAt(haystack: Uint8Array, offset: number, needle: Uint8Array): boolean {
  if (offset < 0 || offset + needle.length > haystack.length) return false;
  for (let i = 0; i < needle.length; i++) {
    if (haystack[offset + i] !== needle[i]) return false;
  }
  return true;
}

function findSequence(haystack: Uint8Array, needle: Uint8Array): number {
  const limit = haystack.length - needle.length;
  for (let i = 0; i <= limit; i++) {
    if (haystack[i] === needle[0] && bytesEqualAt(haystack, i, needle)) {
      return i;
    }
  }
  return -1;
}

export function parseCustomFlashSize(value: number, unit: BootFirmwareSizeUnit): number {
  if (!Number.isFinite(value) || value <= 0) return NaN;
  const multiplier = unit === 'MiB' ? 1024 * 1024 : unit === 'KiB' ? 1024 : 1;
  return Math.round(value * multiplier);
}

export function formatFlashTag(bytes: number): string {
  if (bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)}m`;
  if (bytes % 1024 === 0) return `${bytes / 1024}k`;
  return `${bytes}b`;
}

export function formatHex32(value: number): string {
  return `0x${(value >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

export function validateFlashSize(
  flashSizeBytes: number,
  includeRomstage: boolean
): { ok: true } | { ok: false; code: 'min' | 'max' | 'align'; minBytes: number } {
  const minBytes = includeRomstage ? MIN_WITH_ROMSTAGE : MIN_STANDALONE;
  if (!Number.isFinite(flashSizeBytes) || flashSizeBytes < minBytes) {
    return { ok: false, code: 'min', minBytes };
  }
  if (flashSizeBytes > MAX_BROWSER_FLASH_BYTES) {
    return { ok: false, code: 'max', minBytes };
  }
  if (flashSizeBytes % ALIGN_BYTES !== 0) {
    return { ok: false, code: 'align', minBytes };
  }
  return { ok: true };
}

/**
 * Mirrors `tools/build_rom.py`: if the input bios is a padded >= 64 KiB ROM image
 * whose 64 KiB tail starts with `IPO_BIOS` or `IPO_Boot_Firmware`, extract the 56 KiB
 * BIOS bank slice `[len - 65536 : len - 8192]`.
 */
export function extractBIOSPayload(rawBIOS: Uint8Array): Uint8Array {
  if (rawBIOS.length >= 65536) {
    const start = rawBIOS.length - 65536;
    if (
      bytesEqualAt(rawBIOS, start, MAGIC_IPO_BIOS) ||
      bytesEqualAt(rawBIOS, start, MAGIC_IPO_BOOT_FIRMWARE)
    ) {
      return rawBIOS.subarray(start, rawBIOS.length - 8192);
    }
  }
  return rawBIOS;
}

/**
 * Parse a flat Flash-XIP ELF32 binary linked with `ld -q --emit-relocs`
 * and relocate all `R_386_32` absolute references to `targetBase`.
 */
export function relocateElf32Romstage(
  elfBytes: Uint8Array,
  targetBase: number
): RelocatedRomstage {
  if (elfBytes.length < 52) {
    throw new Error('Invalid ELF32 romstage: truncated header.');
  }
  if (
    elfBytes[0] !== 0x7f ||
    elfBytes[1] !== 0x45 ||
    elfBytes[2] !== 0x4c ||
    elfBytes[3] !== 0x46
  ) {
    throw new Error('Invalid ELF32 romstage: missing ELF magic.');
  }
  if (elfBytes[4] !== 1 || elfBytes[5] !== 1) {
    throw new Error('Invalid ELF32 romstage: expected 32-bit little-endian ELF.');
  }

  const view = new DataView(elfBytes.buffer, elfBytes.byteOffset, elfBytes.byteLength);
  const eType = view.getUint16(16, true);
  const eMachine = view.getUint16(18, true);
  if (eType !== 2 || eMachine !== 3) {
    throw new Error(`Unsupported ELF32 type/machine (${eType}/${eMachine}); expected ET_EXEC EM_386.`);
  }

  const eShoff = view.getUint32(32, true);
  const eShentsize = view.getUint16(46, true);
  const eShnum = view.getUint16(48, true);
  if (eShoff === 0 || eShentsize < 40 || eShoff + eShentsize * eShnum > elfBytes.length) {
    throw new Error('Invalid ELF32 section header table.');
  }

  interface ElfSection {
    index: number;
    shType: number;
    shFlags: number;
    shAddr: number;
    shOffset: number;
    shSize: number;
    shInfo: number;
    shEntsize: number;
  }

  const sections: ElfSection[] = [];
  for (let i = 0; i < eShnum; i++) {
    const off = eShoff + i * eShentsize;
    sections.push({
      index: i,
      shType: view.getUint32(off + 4, true),
      shFlags: view.getUint32(off + 8, true),
      shAddr: view.getUint32(off + 12, true),
      shOffset: view.getUint32(off + 16, true),
      shSize: view.getUint32(off + 20, true),
      shInfo: view.getUint32(off + 28, true),
      shEntsize: view.getUint32(off + 36, true),
    });
  }

  const SHF_ALLOC = 0x2;
  const SHT_PROGBITS = 1;
  const SHT_NOBITS = 8;
  const SHT_REL = 9;
  const SHT_RELA = 4;

  const allocSections = sections.filter(
    (s) => (s.shFlags & SHF_ALLOC) !== 0 && s.shSize > 0
  );
  const nobits = allocSections.filter((s) => s.shType === SHT_NOBITS);
  if (nobits.length > 0) {
    throw new Error('romstage contains non-zero SHT_NOBITS (.bss); cannot execute pure XIP.');
  }

  const progbits = allocSections.filter((s) => s.shType === SHT_PROGBITS);
  if (progbits.length === 0) {
    throw new Error('romstage ELF contains no SHF_ALLOC SHT_PROGBITS sections.');
  }

  let oldBase = 0xffffffff;
  let oldEnd = 0;
  for (const s of progbits) {
    const start = s.shAddr >>> 0;
    const end = start + s.shSize;
    if (start < oldBase) oldBase = start;
    if (end > oldEnd) oldEnd = end;
  }

  const totalSize = oldEnd - oldBase;
  if (totalSize <= 0 || totalSize > 1024 * 1024) {
    throw new Error(`Unexpected romstage size: ${totalSize} bytes.`);
  }

  const output = new Uint8Array(totalSize);
  const allocIndexSet = new Set(progbits.map((s) => s.index));

  for (const s of progbits) {
    if (s.shOffset + s.shSize > elfBytes.length) {
      throw new Error(`Section ${s.index} exceeds ELF bounds.`);
    }
    output.set(elfBytes.subarray(s.shOffset, s.shOffset + s.shSize), (s.shAddr >>> 0) - oldBase);
  }

  const outView = new DataView(output.buffer, output.byteOffset, output.byteLength);
  const delta = ((targetBase >>> 0) - oldBase) >>> 0;
  let relocCount = 0;

  for (const s of sections) {
    if (s.shType === SHT_RELA) {
      throw new Error('Unexpected SHT_RELA section in i386 romstage ELF.');
    }
    if (s.shType !== SHT_REL || !allocIndexSet.has(s.shInfo)) {
      continue;
    }
    const entSize = s.shEntsize || 8;
    const count = Math.floor(s.shSize / entSize);
    for (let i = 0; i < count; i++) {
      const relPos = s.shOffset + i * entSize;
      const rOffset = view.getUint32(relPos, true);
      const rInfo = view.getUint32(relPos + 4, true);
      const rType = rInfo & 0xff;

      if (rType === 1) {
        // R_386_32: absolute 32-bit address -> shift by delta (mod 2^32)
        const patchOff = (rOffset >>> 0) - oldBase;
        if (patchOff < 0 || patchOff + 4 > output.length) {
          throw new Error(`Relocation offset out of range: ${patchOff}`);
        }
        const cur = outView.getUint32(patchOff, true);
        outView.setUint32(patchOff, (cur + delta) >>> 0, true);
        relocCount++;
      } else if (rType === 2) {
        // R_386_PC32: IP-relative, invariant across uniform base shift
        continue;
      } else {
        throw new Error(`Unsupported x86 ELF relocation type ${rType}`);
      }
    }
  }

  return {
    binary: output,
    oldBase,
    newBase: targetBase >>> 0,
    relocCount,
    sectionCount: progbits.length,
  };
}

/**
 * Assemble complete SPI flash ROM binary mirroring `IPO_Boot_Firmware/tools/build_rom.py`.
 */
export function assembleFlashRom(params: {
  flashSizeBytes: number;
  initBin: Uint8Array;
  resetBin: Uint8Array;
  biosPayload: Uint8Array;
  relocatedRomstage: Uint8Array | null;
}): Uint8Array {
  const { flashSizeBytes, initBin, resetBin, biosPayload, relocatedRomstage } = params;
  const romstageLen = relocatedRomstage ? relocatedRomstage.length : 0;

  if (initBin.length > 8176) {
    throw new Error(`init.bin (${initBin.length} B) exceeds 8176-byte bootblock slot.`);
  }
  if (resetBin.length !== 16) {
    throw new Error(`reset.bin (${resetBin.length} B) must be exactly 16 bytes.`);
  }
  if (biosPayload.length > EXT_FW_MAX) {
    throw new Error(`BIOS payload (${biosPayload.length} B) exceeds 65,520-byte limit.`);
  }

  const fwOffset = flashSizeBytes - 65536;
  const initOffset = flashSizeBytes - 8192;
  const resetOffset = flashSizeBytes - 16;
  const flashPhysBase = (0x100000000 - flashSizeBytes) >>> 0;

  if (relocatedRomstage && relocatedRomstage.length > fwOffset) {
    throw new Error(
      `romstage (${relocatedRomstage.length} B) overflows flash bank before bios slot.`
    );
  }

  const out = new Uint8Array(flashSizeBytes);
  out.fill(0xff);

  let romstagePaddr = 0;
  if (relocatedRomstage && relocatedRomstage.length > 0) {
    out.set(relocatedRomstage, 0);
    romstagePaddr = flashPhysBase;
  }

  let fwExtPaddr = 0;
  let fwExtSize = 0;
  if (biosPayload.length > 0) {
    if (biosPayload.length <= BANK_FW_MAX) {
      out.set(biosPayload, fwOffset);
    } else {
      const romstageEnd = (romstageLen + 15) & ~15;
      if (romstageEnd + biosPayload.length > fwOffset) {
        throw new Error(
          `Extended bios (${biosPayload.length} B) exceeds free flash before 0xF0000.`
        );
      }
      out.set(biosPayload, romstageEnd);
      // Mirror first 12 bytes (signature) to fwOffset so Contract 2 / header probes see it
      out.set(biosPayload.subarray(0, Math.min(12, biosPayload.length)), fwOffset);
      fwExtPaddr = (flashPhysBase + romstageEnd) >>> 0;
      fwExtSize = biosPayload.length;
    }
  }

  const initCopy = new Uint8Array(initBin);
  const hdrIdx = findSequence(initCopy, MAGIC_IPORST);
  if (hdrIdx < 0 || hdrIdx + 24 > initCopy.length) {
    throw new Error("Could not locate 'IPORST\\0\\0' header inside init.bin.");
  }
  const initView = new DataView(initCopy.buffer, initCopy.byteOffset, initCopy.byteLength);
  initView.setUint32(hdrIdx + 8, romstagePaddr >>> 0, true);
  initView.setUint32(hdrIdx + 12, romstageLen >>> 0, true);
  initView.setUint32(hdrIdx + 16, fwExtPaddr >>> 0, true);
  initView.setUint32(hdrIdx + 20, fwExtSize >>> 0, true);

  out.set(initCopy, initOffset);
  out.set(resetBin, resetOffset);
  return out;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function compressWithStream(
  data: Uint8Array,
  format: 'gzip' | 'deflate-raw'
): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream(format);
    const writer = cs.writable.getWriter();
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    void writer.write(copy).then(() => writer.close());
    const buf = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

export async function packageSingleFileZip(
  entryName: string,
  content: Uint8Array
): Promise<Uint8Array> {
  const nameBytes = new TextEncoder().encode(entryName);
  const crc = crc32(content);
  const deflated = await compressWithStream(content, 'deflate-raw');
  const method = deflated ? 8 : 0;
  const payload = deflated ?? content;

  const localHeaderSize = 30 + nameBytes.length;
  const centralHeaderSize = 46 + nameBytes.length;
  const totalSize = localHeaderSize + payload.length + centralHeaderSize + 22;

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  // Local file header
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 0x0800, true); // UTF-8 filename flag
  view.setUint16(8, method, true);
  view.setUint16(10, dosTime, true);
  view.setUint16(12, dosDate, true);
  view.setUint32(14, crc, true);
  view.setUint32(18, payload.length >>> 0, true);
  view.setUint32(22, content.length >>> 0, true);
  view.setUint16(26, nameBytes.length, true);
  view.setUint16(28, 0, true);
  out.set(nameBytes, 30);
  out.set(payload, localHeaderSize);

  const cdOffset = localHeaderSize + payload.length;
  view.setUint32(cdOffset, 0x02014b50, true);
  view.setUint16(cdOffset + 4, 20, true);
  view.setUint16(cdOffset + 6, 20, true);
  view.setUint16(cdOffset + 8, 0x0800, true);
  view.setUint16(cdOffset + 10, method, true);
  view.setUint16(cdOffset + 12, dosTime, true);
  view.setUint16(cdOffset + 14, dosDate, true);
  view.setUint32(cdOffset + 16, crc, true);
  view.setUint32(cdOffset + 20, payload.length >>> 0, true);
  view.setUint32(cdOffset + 24, content.length >>> 0, true);
  view.setUint16(cdOffset + 28, nameBytes.length, true);
  view.setUint16(cdOffset + 30, 0, true);
  view.setUint16(cdOffset + 32, 0, true);
  view.setUint16(cdOffset + 34, 0, true);
  view.setUint16(cdOffset + 36, 0, true);
  view.setUint32(cdOffset + 38, 0o100644 << 16, true);
  view.setUint32(cdOffset + 42, 0, true);
  out.set(nameBytes, cdOffset + 46);

  const eocdOffset = cdOffset + centralHeaderSize;
  view.setUint32(eocdOffset, 0x06054b50, true);
  view.setUint16(eocdOffset + 4, 0, true);
  view.setUint16(eocdOffset + 6, 0, true);
  view.setUint16(eocdOffset + 8, 1, true);
  view.setUint16(eocdOffset + 10, 1, true);
  view.setUint32(eocdOffset + 12, centralHeaderSize, true);
  view.setUint32(eocdOffset + 16, cdOffset, true);
  view.setUint16(eocdOffset + 20, 0, true);

  return out;
}

function writeOctal(buf: Uint8Array, offset: number, width: number, value: number): void {
  const str = Math.max(0, Math.floor(value)).toString(8).padStart(width - 1, '0');
  const trimmed = str.slice(-(width - 1));
  for (let i = 0; i < trimmed.length; i++) {
    buf[offset + i] = trimmed.charCodeAt(i);
  }
  buf[offset + width - 1] = 0;
}

export async function packageSingleFileTarGz(
  entryName: string,
  content: Uint8Array
): Promise<Uint8Array> {
  const paddedData = (content.length + 511) & ~511;
  const tar = new Uint8Array(512 + paddedData + 1024);
  const nameBytes = new TextEncoder().encode(entryName);
  tar.set(nameBytes.subarray(0, 100), 0);
  writeOctal(tar, 100, 8, 0o644);
  writeOctal(tar, 108, 8, 0);
  writeOctal(tar, 116, 8, 0);
  writeOctal(tar, 124, 12, content.length);
  writeOctal(tar, 136, 12, Math.floor(Date.now() / 1000));
  for (let i = 148; i < 156; i++) tar[i] = 0x20;
  tar[156] = 0x30; // '0' regular file
  const ustar = asciiBytes('ustar\0');
  tar.set(ustar, 257);
  tar[263] = 0x30;
  tar[264] = 0x30;

  let cksum = 0;
  for (let i = 0; i < 512; i++) cksum += tar[i];
  const ckStr = cksum.toString(8).padStart(6, '0');
  for (let i = 0; i < 6; i++) tar[148 + i] = ckStr.charCodeAt(i);
  tar[154] = 0;
  tar[155] = 0x20;

  tar.set(content, 512);
  const gz = await compressWithStream(tar, 'gzip');
  if (!gz) {
    throw new Error('Gzip CompressionStream is not supported by this browser.');
  }
  return gz;
}

function sha256PureJs(bytes: Uint8Array): string {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const totalBits = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes, 0);
  padded[bytes.length] = 0x80;
  const pv = new DataView(padded.buffer);
  pv.setUint32(paddedLen - 8, Math.floor(totalBits / 0x100000000), false);
  pv.setUint32(paddedLen - 4, totalBits >>> 0, false);

  const W = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let t = 0; t < 16; t++) W[t] = pv.getUint32(off + t * 4, false);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(7, W[t - 15]) ^ rotr(18, W[t - 15]) ^ (W[t - 15] >>> 3);
      const s1 = rotr(17, W[t - 2]) ^ rotr(19, W[t - 2]) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H, (w) => w.toString(16).padStart(8, '0')).join('');
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      // Fallback on insecure contexts or large buffers
    }
  }
  return sha256PureJs(bytes);
}

const kitCache = new Map<string, Promise<BootFirmwareKitAssets>>();

async function fetchBinary(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function loadBootFirmwareKit(
  downloadsBase: string,
  withBIOS = true
): Promise<BootFirmwareKitAssets> {
  const normalizedBase = downloadsBase.endsWith('/') ? downloadsBase : `${downloadsBase}/`;
  const kitBase = `${normalizedBase}boot-firmware-kit/`;
  let promise = kitCache.get(kitBase);
  if (!promise) {
    promise = (async () => {
      const manifestRes = await fetch(`${kitBase}manifest.json`);
      if (!manifestRes.ok) {
        throw new Error(`HTTP ${manifestRes.status} loading boot-firmware-kit manifest`);
      }
      const manifest = (await manifestRes.json()) as BootFirmwareKitManifest;
      const [romstageElf, initBin, resetBin, payloadBin] = await Promise.all([
        fetchBinary(`${kitBase}${manifest.files['romstage-reloc.elf'] ? 'romstage-reloc.elf' : ''}`),
        fetchBinary(`${kitBase}init.bin`),
        fetchBinary(`${kitBase}reset.bin`),
        fetchBinary(`${kitBase}payload.bin`),
      ]);
      return { manifest, romstageElf, initBin, resetBin, payloadBin };
    })().catch((err) => {
      kitCache.delete(kitBase);
      throw err;
    });
    kitCache.set(kitBase, promise);
  }
  const assets = await promise;
  if (withBIOS && !assets.defaultBIOSBin) {
    try {
      assets.defaultBIOSBin = await fetchBinary(`${normalizedBase}bios.bin`);
    } catch {
      // Caller handles missing bios fallback cleanly
    }
  }
  return assets;
}

export async function compileCustomBootFirmware(
  assets: BootFirmwareKitAssets,
  options: BuildBootFirmwareOptions
): Promise<BuiltBootFirmwareResult> {
  const t0 = performance.now();
  const useRomstage = options.includeRomstage && options.flashSizeBytes >= MIN_WITH_ROMSTAGE;
  const check = validateFlashSize(options.flashSizeBytes, useRomstage);
  if (!check.ok) {
    throw new Error(`Invalid flash size (${options.flashSizeBytes} B): ${check.code}`);
  }

  let rawFw: Uint8Array;
  if (options.biosSource === 'blank') {
    rawFw = new Uint8Array(0);
  } else if (options.biosSource === 'standalone') {
    rawFw = assets.payloadBin;
  } else if (options.biosSource === 'custom') {
    if (!options.customBIOSBytes || options.customBIOSBytes.length === 0) {
      throw new Error('Missing custom bios binary.');
    }
    rawFw = options.customBIOSBytes;
  } else {
    if (!assets.defaultBIOSBin || assets.defaultBIOSBin.length === 0) {
      throw new Error('IPO_BIOS binary could not be loaded.');
    }
    rawFw = assets.defaultBIOSBin;
  }

  const biosPayload = rawFw.length > 0 ? extractBIOSPayload(rawFw) : rawFw;
  if (biosPayload.length > EXT_FW_MAX) {
    throw new Error(`BIOS payload (${biosPayload.length} B) exceeds ${EXT_FW_MAX} bytes.`);
  }

  let relocatedRomstage: Uint8Array | null = null;
  let romstageBase: number | null = null;
  let relocCount = 0;

  if (useRomstage) {
    const targetBase = (0x100000000 - options.flashSizeBytes) >>> 0;
    const relocated = relocateElf32Romstage(assets.romstageElf, targetBase);
    relocatedRomstage = relocated.binary;
    romstageBase = relocated.newBase;
    relocCount = relocated.relocCount;
  }

  const romBytes = assembleFlashRom({
    flashSizeBytes: options.flashSizeBytes,
    initBin: assets.initBin,
    resetBin: assets.resetBin,
    biosPayload,
    relocatedRomstage,
  });

  const tag = formatFlashTag(options.flashSizeBytes);
  const binName = `ipo-boot-firmware-${tag}.bin`;
  const romSha256 = await sha256Hex(romBytes);

  let downloadBytes: Uint8Array;
  let fileName: string;
  let mimeType: string;

  if (options.outputFormat === 'zip') {
    downloadBytes = await packageSingleFileZip(binName, romBytes);
    fileName = `ipo-boot-firmware-${tag}.zip`;
    mimeType = 'application/zip';
  } else if (options.outputFormat === 'tar.gz') {
    downloadBytes = await packageSingleFileTarGz(binName, romBytes);
    fileName = `ipo-boot-firmware-${tag}.tar.gz`;
    mimeType = 'application/gzip';
  } else {
    downloadBytes = romBytes;
    fileName = binName;
    mimeType = 'application/octet-stream';
  }

  const downloadSha256 =
    downloadBytes === romBytes ? romSha256 : await sha256Hex(downloadBytes);
  const compileMs = Math.max(1, Math.round(performance.now() - t0));

  return {
    romBytes,
    downloadBytes,
    fileName,
    mimeType,
    romSha256,
    downloadSha256,
    flashSizeBytes: options.flashSizeBytes,
    romstageBase,
    relocCount,
    romstageBytes: relocatedRomstage ? relocatedRomstage.length : 0,
    biosBytes: biosPayload.length,
    compileMs,
  };
}
