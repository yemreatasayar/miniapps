import type { MetadataSummary } from "./types";

type ExifrModule = {
  parse: (file: Blob, options?: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
};

function getString(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function getDateLabel(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toLocaleString("tr-TR", {
      dateStyle: "medium",
      timeStyle: "short",
    });
  }

  return getString(value);
}

async function readTags(file: Blob, exifr: ExifrModule): Promise<Record<string, unknown>> {
  const options = { tiff: true, exif: true, gps: true, xmp: true, iptc: true, icc: false, jfif: false };
  const header = new DataView(await file.slice(0, 12).arrayBuffer());
  if (header.byteLength === 12 && header.getUint32(0) === 0x52494646 && header.getUint32(8) === 0x57454250) {
    // Exifr does not read WebP containers. Read EXIF chunks as standalone TIFF.
    const end = header.getUint32(4, true) + 8;
    if (end !== file.size) throw new Error("Invalid WebP size");

    const tags: Record<string, unknown> = {};
    for (let offset = 12; offset < end;) {
      const chunk = new DataView(await file.slice(offset, offset + 8).arrayBuffer());
      const kind = chunk.getUint32(0);
      const size = chunk.getUint32(4, true);
      const start = offset + 8;
      offset = start + size + size % 2;
      if (offset > end) throw new Error("Invalid WebP chunk size");

      if (kind === 0x584d5020) throw new Error("WebP XMP is unsupported");
      if (kind === 0x45584946) {
        const prefix = await file.slice(start, start + Math.min(size, 6)).text();
        const tiffStart = prefix === "Exif\0\0" ? start + 6 : start;
        const parsed = await exifr.parse(file.slice(tiffStart, start + size), options);
        if (parsed?.errors) throw new Error("Could not read WebP EXIF");
        Object.assign(tags, parsed);
      }
    }
    return tags;
  }

  const parsed = await exifr.parse(file, options);
  if (parsed?.errors) throw new Error("Could not read metadata");
  return parsed ?? {};
}

export async function readMetadataSummary(file: Blob): Promise<MetadataSummary> {
  try {
    const exifrModule = (await import("exifr")) as unknown as ExifrModule;
    const parsed = await readTags(file, exifrModule);

    const keys = Object.keys(parsed);
    const tagCount = keys.length;
    const make = getString(parsed.Make);
    const model = getString(parsed.Model);
    const camera = [make, model].filter(Boolean).join(" ").trim() || null;
    const capturedAt =
      getDateLabel(parsed.DateTimeOriginal) ??
      getDateLabel(parsed.CreateDate) ??
      getDateLabel(parsed.ModifyDate) ??
      null;
    const orientation = getString(parsed.Orientation);
    const hasGps = keys.some((key) => /^(?:gps|latitude$|longitude$)/i.test(key));

    return {
      hasExif: tagCount > 0,
      hasGps,
      tagCount,
      camera,
      capturedAt,
      orientation,
    };
  } catch {
    return {
      hasExif: null,
      hasGps: null,
      tagCount: null,
      camera: null,
      capturedAt: null,
      orientation: null,
    };
  }
}
