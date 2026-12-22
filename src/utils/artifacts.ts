import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const RELEASE_REPO = 'IPOleksenko/IPO_Systems_Platform';
export const RELEASE_TAG = 'latest';
export const RELEASE_DOWNLOAD_BASE = `https://github.com/${RELEASE_REPO}/releases/download/${RELEASE_TAG}/`;
export const RELEASE_API_URL = `https://api.github.com/repos/${RELEASE_REPO}/releases/tags/${RELEASE_TAG}`;
export const RELEASE_PAGE_URL = `https://github.com/${RELEASE_REPO}/releases/tag/${RELEASE_TAG}`;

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
  download_url?: string;
  featured?: boolean;
}

export interface ArtifactGroup {
  id: string;
  artifacts: Artifact[];
}

interface GitHubReleaseAsset {
  name?: string;
  size?: number;
  digest?: string | null;
  browser_download_url?: string;
  updated_at?: string;
}

interface GitHubReleaseResponse {
  published_at?: string;
  assets?: GitHubReleaseAsset[];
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
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function normalizeSha256(raw: string | null | undefined): string {
  if (!raw) return '';
  const cleaned = raw.trim().replace(/^sha256:/i, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(cleaned) ? cleaned : '';
}

export function getFileSha256(filePath: string): string {
  try {
    const fileBuffer = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(fileBuffer).digest('hex');
  } catch {
    return '';
  }
}

export function getArtifactDownloadUrl(artifact: Artifact): string {
  return artifact.download_url || `${RELEASE_DOWNLOAD_BASE}${encodeURIComponent(artifact.file)}`;
}

function createCatalog(): Artifact[] {
  const bootFirmwareSizes = [
    ['128k', '128 KiB', 128 * 1024],
    ['256k', '256 KiB', 256 * 1024],
    ['512k', '512 KiB', 512 * 1024],
    ['1m', '1 MiB', 1024 * 1024],
    ['2m', '2 MiB', 2 * 1024 * 1024],
    ['4m', '4 MiB', 4 * 1024 * 1024],
    ['8m', '8 MiB', 8 * 1024 * 1024],
    ['16m', '16 MiB', 16 * 1024 * 1024]
  ] as const;
  const archiveFormats = [
    ['zip', 'ZIP'],
    ['tar.gz', 'TAR.GZ'],
    ['tar.bz2', 'TAR.BZ2'],
    ['tar.xz', 'TAR.XZ']
  ] as const;

  return [
    ...archiveFormats.map(([ext, label], idx) => ({
      id: ext === 'zip' ? 'ipo-system-bundle' : `ipo-system-bundle-${ext.replace('.', '-')}`,
      file: `ipo-system-bundle.${ext}`,
      name: 'Complete IPO Systems Bundle (All Projects & Disks)',
      category: 'bundle',
      archive_group: 'ipo-system-bundle',
      archive_format: label,
      ...(idx === 0 ? { featured: true } : {}),
      description: 'Compiled binaries from IPO_Boot_Firmware, IPO_BIOS, and IPO_OS, plus IPO_OS_Software disks and applications.',
      size_formatted: '—',
      sha256: ''
    })),
    {
      id: 'ipo-os-raw',
      file: 'IPO_OS.bin',
      name: 'IPO_OS Kernel Bootable Binary',
      category: 'os',
      description: 'Raw bootable binary containing the IPO_OS MBR bootloader and kernel (linked at 0x100000).',
      size_formatted: '—',
      sha256: ''
    },
    {
      id: 'ipo-disk-blank',
      file: 'disk.img',
      name: 'IPO_OS Blank Raw Disk (512 MiB)',
      category: 'os',
      description: 'Unformatted 512 MiB raw disk image with no filesystem or pre-installed applications.',
      size_bytes: 512 * 1024 * 1024,
      size_formatted: formatBytes(512 * 1024 * 1024),
      sha256: ''
    },
    {
      id: 'ipo-disk-installed',
      file: 'disk-installed.img',
      name: 'IPO_OS Pre-Installed Disk (512 MiB)',
      category: 'software',
      description: 'IPO_FS disk image populated with the applications provided by IPO_OS_Software.',
      size_bytes: 512 * 1024 * 1024,
      size_formatted: formatBytes(512 * 1024 * 1024),
      sha256: ''
    },
    {
      id: 'ipo-disk-clean',
      file: 'disk-clean.img',
      name: 'IPO_OS Clean Formatted Disk (512 MiB)',
      category: 'os',
      description: '512 MiB disk image formatted with IPO_FS, without pre-installed applications.',
      size_bytes: 512 * 1024 * 1024,
      size_formatted: formatBytes(512 * 1024 * 1024),
      sha256: ''
    },
    ...archiveFormats.map(([ext, label]) => ({
      id: ext === 'zip' ? 'ipo-applications' : `ipo-applications-${ext.replace('.', '-')}`,
      file: `applications.${ext}`,
      name: 'IPO_OS Compiled Applications Package',
      category: 'software',
      archive_group: 'ipo-applications',
      archive_format: label,
      description: 'Archive of compiled application binaries, kernel/user drivers, toolchains, libraries, fonts, SDK headers, Slate icons, layouts, and .meta descriptors.',
      size_formatted: '—',
      sha256: ''
    })),
    ...bootFirmwareSizes.map(([slug, size, bytes]) => ({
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
      sha256: ''
    })),
    {
      id: 'ipo-bios',
      file: 'bios.bin',
      name: 'IPO_BIOS',
      category: 'bios',
      description: 'Compiled IPO_BIOS runtime services binary (bios.bin).',
      size_formatted: '—',
      sha256: ''
    }
  ];
}

let cachedReleasePromise: Promise<GitHubReleaseResponse | null> | undefined;

async function fetchLatestReleaseBuildTime(): Promise<GitHubReleaseResponse | null> {
  if (!cachedReleasePromise) {
    cachedReleasePromise = (async () => {
      try {
        const res = await fetch(RELEASE_API_URL, {
          headers: { Accept: 'application/vnd.github+json' },
          signal: AbortSignal.timeout(5000)
        });
        if (!res.ok) return null;
        return (await res.json()) as GitHubReleaseResponse;
      } catch {
        return null;
      }
    })();
  }
  return cachedReleasePromise;
}

export async function getRealArtifacts(): Promise<{ artifacts: Artifact[]; buildDate: string }> {
  let artifacts: Artifact[] = [];
  let buildDate = '';
  const releaseDir = path.resolve('.release-artifacts');
  const manifestPath = path.join(releaseDir, 'manifest.json');

  if (fs.existsSync(manifestPath)) {
    try {
      const raw = fs.readFileSync(manifestPath, 'utf-8');
      const data = JSON.parse(raw);
      artifacts = Array.isArray(data.artifacts) ? data.artifacts : [];
      buildDate = data.build_date ? new Date(data.build_date).toLocaleDateString() : '';
    } catch {
      artifacts = [];
    }
  }

  if (artifacts.length === 0) {
    artifacts = createCatalog();
    const release = await fetchLatestReleaseBuildTime();
    if (release?.assets?.length) {
      const byName = new Map(release.assets.map((asset) => [asset.name ?? '', asset]));
      if (release.published_at) {
        buildDate = new Date(release.published_at).toLocaleDateString();
      }
      for (const art of artifacts) {
        const asset = byName.get(art.file);
        if (!asset) continue;
        if (typeof asset.size === 'number' && asset.size > 0) {
          art.size_bytes = asset.size;
          art.size_formatted = formatBytes(asset.size);
        }
        const digest = normalizeSha256(asset.digest);
        if (digest) art.sha256 = digest;
        if (asset.browser_download_url) art.download_url = asset.browser_download_url;
      }
    }
  }

  const knownArchiveGroups: Record<string, string> = {
    'ipo-system-bundle': 'ipo-system-bundle',
    'ipo-applications': 'ipo-applications',
  };

  for (const art of artifacts) {
    const format = ['tar.gz', 'tar.bz2', 'tar.xz'].find((extension) => art.file.endsWith(`.${extension}`))
      ?? (art.file.endsWith('.zip') ? 'zip' : undefined);
    const archiveGroup = art.archive_group ?? knownArchiveGroups[art.id];
    if (format && archiveGroup) {
      art.archive_group = archiveGroup;
      art.archive_format ??= format.toUpperCase();
    }

    const filePath = path.join(releaseDir, art.file);
    if (fs.existsSync(filePath)) {
      try {
        const stat = fs.statSync(filePath);
        art.size_bytes = stat.size;
        art.size_formatted = formatBytes(stat.size);
        art.sha256 = getFileSha256(filePath);
      } catch {
        // leave manifest values intact if stat fails
      }
    } else {
      art.sha256 = normalizeSha256(art.sha256);
    }

    art.download_url = getArtifactDownloadUrl(art);
  }

  return { artifacts, buildDate };
}
