import type { SanitizableImage } from "../lib/types";

type ImageGridProps = {
  images: SanitizableImage[];
  exportResults: ReadonlyMap<string, boolean | null>;
};

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  const units = ["KB", "MB", "GB"];
  let value = size / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`;
}

function outputGpsLabel(hasGps: boolean | null | undefined): string | null {
  if (hasGps === undefined) return null;
  if (hasGps === null) return "İndirilen kopyada GPS kontrolü başarısız.";
  return hasGps ? "İndirilen kopyada GPS bulundu." : "İndirilen kopyada GPS yok (doğrulandı).";
}

export default function ImageGrid({ images, exportResults }: ImageGridProps) {
  return (
    <section className="image-grid">
      {images.map((image) => (
        <article key={image.id} className="image-card">
          <div className="image-media">
            <img src={image.thumbnail} alt={image.fileName} className="image-thumb" />
          </div>

          <div className="image-card-body">
            <div className="image-card-header">
              <div>
                <h2>{image.fileName}</h2>
                <p>
                  {image.width} × {image.height} · {formatBytes(image.fileSize)}
                </p>
              </div>
            </div>

            <div className="chip-row">
              <span className={`status-chip${image.metadata.hasExif ? " is-active" : ""}`}>
                {image.metadata.hasExif === null ? "EXIF belirlenemedi" : image.metadata.hasExif ? "EXIF bulundu" : "EXIF yok"}
              </span>
              <span className={`status-chip${image.metadata.hasGps ? " is-danger" : ""}`}>
                {image.metadata.hasGps === null ? "GPS belirlenemedi" : image.metadata.hasGps ? "GPS bulundu" : "GPS yok"}
              </span>
              {image.metadata.tagCount !== null && <span className="status-chip">Etiket: {image.metadata.tagCount}</span>}
            </div>

            <dl className="detail-grid">
              <div>
                <dt>Kamera</dt>
                <dd>{image.metadata.camera ?? (image.metadata.hasExif === null ? "Belirlenemedi" : "Bulunamadı")}</dd>
              </div>
              <div>
                <dt>Çekim</dt>
                <dd>{image.metadata.capturedAt ?? (image.metadata.hasExif === null ? "Belirlenemedi" : "Bulunamadı")}</dd>
              </div>
              <div>
                <dt>Yön</dt>
                <dd>{image.metadata.orientation ?? (image.metadata.hasExif === null ? "Belirlenemedi" : "Standart")}</dd>
              </div>
            </dl>

            {image.metadata.hasExif === null && <p className="inline-note">Metadata okunamadı. Yine de bir kopya üretilebilir.</p>}
            <div aria-live="polite">
              {exportResults.has(image.id) && <p className="inline-note">{outputGpsLabel(exportResults.get(image.id))}</p>}
            </div>
          </div>
        </article>
      ))}
    </section>
  );
}
