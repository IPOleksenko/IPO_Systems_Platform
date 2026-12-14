import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export interface Artifact {
  id: string;
  file: string;
  name: string;
  category: string;
  description: string;
  archive_group?: string;
  download_group?: string;
  archive_format?: string;
  rom_size?: string;
  rom_size_bytes?: number;
  size_bytes?: number;
  size_formatted: string;
  sha256: string;
  featured?: boolean;
}

export interface ArtifactGroup {
  id: string;
  artifacts: Artifact[];
}

const artifactTranslationKeys: Record<string, string> = {
  'ipo-os-raw': 'artifact_labels.ipo_os_raw',
  'ipo-disk-blank': 'artifact_labels.ipo_disk_blank',
  'ipo-disk-installed': 'artifact_labels.ipo_disk_installed',
  'ipo-disk-clean': 'artifact_labels.ipo_disk_clean',
  'ipo-applications': 'artifact_labels.ipo_applications',
  'ipo-bios': 'artifact_labels.ipo_bios'
};

export function getArtifactTranslationKey(artifactId: string): string | undefined {
  return artifactTranslationKeys[artifactId];
}

export function groupArtifacts(artifacts: Artifact[]): ArtifactGroup[] {
  const groups = new Map<string, ArtifactGroup>();
  for (const artifact of artifacts) {
    const id = artifact.archive_group ?? artifact.download_group ?? artifact.id;
    const group = groups.get(id) ?? { id, artifacts: [] };
    group.artifacts.push(artifact);
    groups.set(id, group);
  }
  return [...groups.values()];
}

export function getArtifactFormat(artifact: Artifact): string {
  if (artifact.archive_format) return artifact.archive_format;
  return artifact.file.split('.').pop()?.toUpperCase() ?? 'FILE';
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0 || isNaN(bytes)) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function getFileSha256(filePath: string): string {
  try {
    const fileBuffer = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(fileBuffer).digest('hex');
  } catch {
    return 'Pre-compiled release';
  }
}

export function getRealArtifacts(): { artifacts: Artifact[]; buildDate: string } {
  let artifacts: Artifact[] = [];
  let buildDate = '';
  const downloadsDir = path.resolve('public/downloads');
  const manifestPath = path.join(downloadsDir, 'manifest.json');

  if (fs.existsSync(manifestPath)) {
    try {
      const raw = fs.readFileSync(manifestPath, 'utf-8');
      const data = JSON.parse(raw);
      artifacts = data.artifacts || [];
      buildDate = data.build_date ? new Date(data.build_date).toLocaleDateString() : '';
    } catch {
      artifacts = [];
    }
  }

  // Base fallback structure if manifest does not exist
  if (artifacts.length === 0) {
    const boot_firmwareSizes = [
      ['128k', '128 KiB', 128 * 1024],
      ['256k', '256 KiB', 256 * 1024],
      ['512k', '512 KiB', 512 * 1024],
      ['1m', '1 MiB', 1024 * 1024],
      ['2m', '2 MiB', 2 * 1024 * 1024],
      ['4m', '4 MiB', 4 * 1024 * 1024],
      ['8m', '8 MiB', 8 * 1024 * 1024],
      ['16m', '16 MiB', 16 * 1024 * 1024]
    ] as const;
    artifacts = [
      {
        id: 'ipo-system-bundle',
        file: 'ipo-system-bundle.zip',
        name: 'Complete IPO Systems Bundle (All Projects & Disks)',
        category: 'bundle',
        archive_group: 'ipo-system-bundle',
        archive_format: 'ZIP',
        featured: true,
        description: 'All compiled binaries across the platform: Boot Firmware (boot_firmware.bin), BIOS (bios.bin), IPO_OS kernel binary (IPO_OS.bin), clean and pre-installed disks (disk-clean.img, disk-installed.img), and pre-compiled applications, drivers, headers, and assets package (applications.zip).',
        size_formatted: '0 B',
        sha256: 'Pre-compiled release'
      },
      {
        id: 'ipo-os-raw',
        file: 'IPO_OS.bin',
        name: 'IPO_OS Kernel Bootable Binary',
        category: 'os',
        description: 'Raw bootable binary containing the Stage1/MBR bootloader and IPO_OS kernel (linked at 0x100000).',
        size_formatted: '0 B',
        sha256: 'Pre-compiled release'
      },
      {
        id: 'ipo-disk-blank',
        file: 'disk.img',
        name: 'IPO_OS Blank Raw Disk (512 MiB)',
        category: 'os',
        description: 'Unformatted 512 MiB raw disk image with no filesystem or pre-installed applications.',
        size_formatted: '0 B',
        sha256: 'Pre-compiled release'
      },
      {
        id: 'ipo-disk-installed',
        file: 'disk-installed.img',
        name: 'IPO_OS Pre-Installed Disk (512 MiB)',
        category: 'software',
        description: 'Ready-to-use 512 MiB IPO_FS disk image with applications, drivers, DOOM, toolchains, runtime libraries, headers, data assets, and fonts pre-installed.',
        size_formatted: '0 B',
        sha256: 'Pre-compiled release'
      },
      {
        id: 'ipo-disk-clean',
        file: 'disk-clean.img',
        name: 'IPO_OS Clean Formatted Disk (512 MiB)',
        category: 'os',
        description: 'Clean 512 MiB disk image formatted with 64-bit dynamic IPO_FS without pre-installed applications.',
        size_formatted: '0 B',
        sha256: 'Pre-compiled release'
      },
      {
        id: 'ipo-applications',
        file: 'applications.zip',
        name: 'IPO_OS Compiled Applications Package',
        category: 'software',
        archive_group: 'ipo-applications',
        archive_format: 'ZIP',
        description: 'Compiled production binaries: applications, drivers, DOOM, in-OS toolchains (GCC, G++, TCC, Lua, MicroPython, NASM), runtime libraries (libc, libm, libstdc++, libapp, tinygl), SDK headers, data assets, and fonts.',
        size_formatted: '0 B',
        sha256: 'Pre-compiled release'
      },
      ...boot_firmwareSizes.map(([slug, size, bytes]) => ({
        id: `ipo-boot-firmware-${slug}`,
        file: `ipo-boot-firmware${slug === '4m' ? '' : `-${slug}`}.bin`,
        name: `IPO_Boot_Firmware (${size})`,
        category: 'boot_firmware',
        download_group: 'ipo-boot-firmware',
        rom_size: size,
        rom_size_bytes: bytes,
        description: `IPO_Boot_Firmware image sized for a ${size} flash chip.`,
        size_bytes: bytes,
        size_formatted: formatBytes(bytes),
        sha256: 'Pre-compiled release'
      })),
      {
        id: 'ipo-bios',
        file: 'bios.bin',
        name: 'IPO_BIOS',
        category: 'bios',
        description: 'Compiled IPO_BIOS runtime services binary (bios.bin).',
        size_formatted: '0 B',
        sha256: 'Pre-compiled release'
      }
    ];
  }

  const knownArchiveGroups: Record<string, string> = {
    'ipo-system-bundle': 'ipo-system-bundle',
    'ipo-applications': 'ipo-applications',
  };
  for (const artifact of artifacts) {
    const format = ['tar.gz', 'tar.bz2', 'tar.xz'].find((extension) => artifact.file.endsWith(`.${extension}`))
      ?? (artifact.file.endsWith('.zip') ? 'zip' : undefined);
    const archiveGroup = artifact.archive_group ?? knownArchiveGroups[artifact.id];
    if (format && archiveGroup) {
      artifact.archive_group = archiveGroup;
      artifact.archive_format ??= format.toUpperCase();
    }
  }

  // Always enrich/override with real file size and sha256 directly from disk
  for (const art of artifacts) {
    const filePath = path.join(downloadsDir, art.file);
    if (fs.existsSync(filePath)) {
      try {
        const stat = fs.statSync(filePath);
        art.size_bytes = stat.size;
        art.size_formatted = formatBytes(stat.size);
        if (!art.sha256 || art.sha256 === 'Pre-compiled release') {
          art.sha256 = getFileSha256(filePath);
        }
      } catch {
        // keep existing formatted size if stat fails
      }
    }
  }

  return { artifacts, buildDate };
}
