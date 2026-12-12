import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');

export const APPROVED_IMAGE_HOSTS = new Set([
  'upload.wikimedia.org',
  'thumb.wikimedia.org',
  'commons.wikimedia.org',
]);

export const MAX_REMOTE_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MIN_RASTER_WIDTH = 320;
export const MIN_RASTER_HEIGHT = 180;

function isPrivateOrLocalHostname(hostname = '') {
  const host = hostname.toLowerCase().trim();
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|::1$|fc00:|fe80:)/.test(host)) {
    return true;
  }
  return false;
}

export function validateRemoteImageUrl(rawUrl = '', allowedHosts = APPROVED_IMAGE_HOSTS) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, reason: 'empty_url' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'malformed_url' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'non_https_url' };
  }
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLocalHostname(host)) {
    return { ok: false, reason: 'private_host_rejected' };
  }
  if (allowedHosts && !allowedHosts.has(host)) {
    return { ok: false, reason: `unapproved_host:${host}` };
  }
  return { ok: true, url: parsed.toString(), host };
}

/**
 * Inspects actual binary headers to verify JPEG / PNG / WebP / SVG integrity,
 * reject HTML error pages, and parse pixel dimensions without external binaries.
 */
export function inspectImageBuffer(buf, expectedExt = '') {
  if (!buf || buf.length < 100) {
    return { ok: false, reason: 'empty_or_truncated_image_file' };
  }

  const headText = buf.subarray(0, Math.min(512, buf.length)).toString('utf8').trim().toLowerCase();
  if (headText.startsWith('<!doctype') || headText.startsWith('<html') || headText.includes('<head>')) {
    return { ok: false, reason: 'html_error_page_rejected' };
  }

  const ext = String(expectedExt || '').toLowerCase();

  // SVG check
  if (ext === '.svg' || headText.startsWith('<svg') || headText.includes('<svg')) {
    const text = buf.toString('utf8');
    if (!/<svg\b/i.test(text) || !/<\/svg>/i.test(text)) {
      return { ok: false, reason: 'malformed_svg_markup' };
    }
    const vb = text.match(/viewBox=["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)\s*["']/i);
    const width = vb ? Math.round(Number(vb[1])) : 800;
    const height = vb ? Math.round(Number(vb[2])) : 450;
    return { ok: true, format: 'svg', width, height, size: buf.length };
  }

  // PNG signature + IHDR dimensions
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    if (ext && ext !== '.png') return { ok: false, reason: 'extension_signature_mismatch' };
    const width = buf.length >= 24 ? buf.readUInt32BE(16) : 0;
    const height = buf.length >= 24 ? buf.readUInt32BE(20) : 0;
    if (width < MIN_RASTER_WIDTH || height < MIN_RASTER_HEIGHT) {
      return { ok: false, reason: `image_dimensions_too_small:${width}x${height}` };
    }
    return { ok: true, format: 'png', width, height, size: buf.length };
  }

  // WebP signature + VP8/VP8L/VP8X dimensions
  if (
    buf.length >= 25 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    if (ext && ext !== '.webp') return { ok: false, reason: 'extension_signature_mismatch' };
    const chunk = buf.subarray(12, 16).toString('ascii');
    let width = 0;
    let height = 0;
    if (chunk === 'VP8X' && buf.length >= 30) {
      width = 1 + buf.readUIntLE(24, 3);
      height = 1 + buf.readUIntLE(27, 3);
    } else if (chunk === 'VP8 ' && buf.length >= 30) {
      width = buf.readUInt16LE(26) & 0x3fff;
      height = buf.readUInt16LE(28) & 0x3fff;
    } else if (chunk === 'VP8L' && buf.length >= 25) {
      const b = buf.readUInt32LE(21);
      width = (b & 0x3fff) + 1;
      height = ((b >> 14) & 0x3fff) + 1;
    }
    if (width > 0 && (width < MIN_RASTER_WIDTH || height < MIN_RASTER_HEIGHT)) {
      return { ok: false, reason: `image_dimensions_too_small:${width}x${height}` };
    }
    return { ok: true, format: 'webp', width: width || 800, height: height || 450, size: buf.length };
  }

  // JPEG signature + SOFn dimensions
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    if (ext && ext !== '.jpg' && ext !== '.jpeg') {
      return { ok: false, reason: 'extension_signature_mismatch' };
    }
    let width = 0;
    let height = 0;
    let offset = 2;
    while (offset + 8 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buf[offset + 1];
      if (marker === 0xd8 || marker === 0xd9) {
        offset += 2;
        continue;
      }
      const segLen = buf.readUInt16BE(offset + 2);
      if (segLen < 2) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (offset + 9 <= buf.length) {
          height = buf.readUInt16BE(offset + 5);
          width = buf.readUInt16BE(offset + 7);
        }
        break;
      }
      offset += 2 + segLen;
    }
    if (width < MIN_RASTER_WIDTH || height < MIN_RASTER_HEIGHT) {
      return { ok: false, reason: `image_dimensions_too_small:${width}x${height}` };
    }
    return { ok: true, format: 'jpeg', width, height, size: buf.length };
  }

  return { ok: false, reason: 'unsupported_or_corrupt_image_signature' };
}

/**
 * Safely downloads a licensed remote image over HTTPS into public/images/photos/<filename>
 * with host allowlist, redirect validation, MIME + byte-signature verification, and non-overwrite protection.
 */
export async function downloadVerifiedImage(url, destFilename, options = {}) {
  const allowedHosts = options.allowedHosts || APPROVED_IMAGE_HOSTS;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 12000;
  const maxBytes = options.maxBytes ?? MAX_REMOTE_IMAGE_BYTES;
  const photosDir = options.photosDir || path.join(ROOT_DIR, 'public', 'images', 'photos');

  const safeName = path.basename(String(destFilename || '')).replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!safeName || safeName.includes('..') || !/\.(jpg|jpeg|png|webp)$/i.test(safeName)) {
    return { ok: false, reason: 'invalid_destination_filename' };
  }

  const destPath = path.resolve(photosDir, safeName);
  const resolvedBase = path.resolve(photosDir);
  if (!destPath.startsWith(`${resolvedBase}${path.sep}`)) {
    return { ok: false, reason: 'path_traversal_rejected' };
  }

  if (!options.overwrite) {
    try {
      const existingBuf = await fs.readFile(destPath);
      const checkExisting = inspectImageBuffer(existingBuf, path.extname(safeName));
      if (checkExisting.ok) {
        return {
          ok: true,
          reusedExisting: true,
          webPath: `/images/photos/${safeName}`,
          diskPath: destPath,
          width: checkExisting.width,
          height: checkExisting.height,
          format: checkExisting.format,
          size: existingBuf.length,
        };
      }
    } catch {}
  }

  let currentUrl = url;
  let response = null;
  for (let hop = 0; hop <= 3; hop += 1) {
    const urlCheck = validateRemoteImageUrl(currentUrl, allowedHosts);
    if (!urlCheck.ok) return urlCheck;

    try {
      response = await fetchImpl(urlCheck.url, {
        redirect: 'manual',
        headers: {
          'User-Agent': 'MarketLensBot/1.0 (https://marketlens.in; editorial@marketlens.in)',
          Accept: 'image/webp,image/jpeg,image/png,*/*;q=0.5',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : 'download_failed' };
    }

    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers.get('location');
      if (!loc) return { ok: false, reason: 'redirect_without_location' };
      try {
        currentUrl = new URL(loc, urlCheck.url).toString();
      } catch {
        return { ok: false, reason: 'invalid_redirect_url' };
      }
      continue;
    }
    break;
  }

  if (!response || !response.ok) {
    return { ok: false, reason: `http_${response?.status || 'error'}` };
  }

  const ctype = (response.headers.get('content-type') || '').toLowerCase();
  if (ctype && !/^image\/(jpeg|png|webp)/i.test(ctype)) {
    return { ok: false, reason: `unsupported_content_type:${ctype}` };
  }

  const clen = Number(response.headers.get('content-length') || 0);
  if (clen > maxBytes) {
    return { ok: false, reason: `file_too_large:${clen}` };
  }

  const arr = await response.arrayBuffer();
  if (arr.byteLength > maxBytes) {
    return { ok: false, reason: `file_too_large:${arr.byteLength}` };
  }
  const buf = Buffer.from(arr);

  const extMap = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
  const expectedExt = path.extname(safeName) || extMap[ctype.split(';')[0]] || '.jpg';
  const inspected = inspectImageBuffer(buf, expectedExt);
  if (!inspected.ok) {
    return inspected;
  }

  await fs.mkdir(photosDir, { recursive: true });
  await fs.writeFile(destPath, buf);

  return {
    ok: true,
    reusedExisting: false,
    webPath: `/images/photos/${safeName}`,
    diskPath: destPath,
    width: inspected.width,
    height: inspected.height,
    format: inspected.format,
    size: buf.length,
  };
}
