const RELEASE_API_URL = 'https://api.github.com/repos/IPOleksenko/IPO_Systems_Platform/releases/tags/latest';
const CACHE_KEY = 'ipo-latest-release-meta-v1';
const CACHE_TTL_MS = 5 * 60 * 1000;

interface ReleaseAsset {
  name: string;
  size: number;
  digest?: string | null;
  browser_download_url?: string;
}

interface ReleaseMetadata {
  publishedAt?: string;
  assets: Record<string, { size: number; sizeFormatted: string; sha256: string; downloadUrl: string }>;
}

interface ArchiveOption {
  file: string;
  format: string;
  romSize?: string;
  size: string;
  sha256: string;
  downloadUrl?: string;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0 || Number.isNaN(bytes)) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function normalizeSha256(raw: string | null | undefined): string {
  if (!raw) return '';
  const cleaned = raw.trim().replace(/^sha256:/i, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(cleaned) ? cleaned : '';
}

function readCachedMetadata(): ReleaseMetadata | null {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { timestamp: number; data: ReleaseMetadata };
    if (Date.now() - parsed.timestamp > CACHE_TTL_MS) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function writeCachedMetadata(data: ReleaseMetadata): void {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ timestamp: Date.now(), data }));
  } catch {
    // ignore storage quota errors
  }
}

let inFlight: Promise<ReleaseMetadata | null> | null = null;

async function fetchReleaseMetadata(): Promise<ReleaseMetadata | null> {
  const cached = readCachedMetadata();
  if (cached) return cached;
  if (!inFlight) {
    inFlight = (async () => {
      try {
        const res = await fetch(RELEASE_API_URL, {
          headers: { Accept: 'application/vnd.github+json' },
        });
        if (!res.ok) return null;
        const json = (await res.json()) as { published_at?: string; assets?: ReleaseAsset[] };
        const assets: ReleaseMetadata['assets'] = {};
        for (const asset of json.assets ?? []) {
          if (!asset.name || !asset.browser_download_url) continue;
          assets[asset.name] = {
            size: asset.size ?? 0,
            sizeFormatted: formatBytes(asset.size ?? 0),
            sha256: normalizeSha256(asset.digest),
            downloadUrl: asset.browser_download_url,
          };
        }
        const meta: ReleaseMetadata = { publishedAt: json.published_at, assets };
        writeCachedMetadata(meta);
        return meta;
      } catch {
        return null;
      } finally {
        inFlight = null;
      }
    })();
  }
  return inFlight;
}

function updateHashElement(container: HTMLElement, sha: string): void {
  const hashWrap = container.querySelector<HTMLElement>('.meta-hash');
  const shortEl = container.querySelector<HTMLElement>('.meta-hash-short');
  const fullEl = container.querySelector<HTMLElement>('.meta-hash-full');
  const label = sha ? `SHA256: ${sha}` : 'SHA256: —';
  container.title = label;
  if (hashWrap) hashWrap.title = label;
  if (shortEl) shortEl.textContent = sha ? `SHA256: ${sha.slice(0, 12)}...` : 'SHA256: —';
  if (fullEl) fullEl.textContent = sha || '—';
}

function applyReleaseMetadata(meta: ReleaseMetadata): void {
  if (meta.publishedAt) {
    const formattedDate = new Date(meta.publishedAt).toLocaleDateString();
    document.querySelectorAll<HTMLElement>('[data-release-date]').forEach((el) => {
      el.textContent = `📅 ${formattedDate}`;
    });
  }

  document.querySelectorAll<HTMLElement>('[data-release-file]').forEach((card) => {
    const file = card.dataset.releaseFile;
    if (!file) return;
    const asset = meta.assets[file];
    if (!asset) return;

    const sizeEl = card.querySelector<HTMLElement>('[data-release-size]');
    if (sizeEl) sizeEl.textContent = `💾 ${asset.sizeFormatted}`;

    const metaEl = card.querySelector<HTMLElement>('[data-release-meta]') ?? card;
    if (asset.sha256) updateHashElement(metaEl, asset.sha256);

    const link = card.querySelector<HTMLAnchorElement>('[data-release-link]');
    if (link) link.href = asset.downloadUrl;
  });

  document.querySelectorAll<HTMLElement>('.archive-options').forEach((container) => {
    const rawOptions = container.dataset.options;
    if (!rawOptions) return;
    let options: ArchiveOption[];
    try {
      options = JSON.parse(rawOptions) as ArchiveOption[];
    } catch {
      return;
    }

    let changed = false;
    for (const option of options) {
      const asset = meta.assets[option.file];
      if (!asset) continue;
      option.size = asset.sizeFormatted;
      if (asset.sha256) option.sha256 = asset.sha256;
      option.downloadUrl = asset.downloadUrl;
      changed = true;
    }
    if (!changed) return;

    container.dataset.options = JSON.stringify(options);

    const sizeSelect = container.querySelector<HTMLSelectElement>('[data-rom-size]');
    if (sizeSelect?.value === '__custom__') return;

    const formatSelect = container.querySelector<HTMLSelectElement>('[data-archive-format]');
    const selected = options.find(
      (opt) =>
        (!sizeSelect || !opt.romSize || opt.romSize === sizeSelect.value) &&
        (!formatSelect || opt.format === formatSelect.value)
    );
    if (!selected) return;

    const metaEl = container.querySelector<HTMLElement>('[data-option-meta]');
    if (metaEl) {
      const sizeEl = metaEl.querySelector<HTMLElement>('.meta-size');
      if (sizeEl) sizeEl.textContent = `💾 ${selected.size}`;
      if (selected.sha256) updateHashElement(metaEl, selected.sha256);
    }

    const link = container.querySelector<HTMLAnchorElement>('[data-option-download]');
    if (link && selected.downloadUrl) {
      link.href = selected.downloadUrl;
    }
  });
}

let bound = false;

export function initReleaseMetadataSync(): void {
  const runSync = () => {
    void fetchReleaseMetadata().then((meta) => {
      if (meta) applyReleaseMetadata(meta);
    });
  };

  runSync();
  if (!bound) {
    bound = true;
    document.addEventListener('astro:page-load', runSync);
    document.addEventListener('click', (event) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('.open-downloads-btn, #open-downloads-btn, .open-download-modal-btn')) {
        runSync();
      }
    });
  }
}

initReleaseMetadataSync();
