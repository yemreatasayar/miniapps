import { useMemo, useRef, useState } from "react";
import DropZone from "./components/DropZone";
import ImageGrid from "./components/ImageGrid";
import Toast from "./components/Toast";
import {
  IMAGE_INPUT_ACCEPT,
  buildOutputFileName,
  convertImage,
  downloadAsZip,
  downloadBlob,
  isSupportedImageFile,
  loadConvertibleImage,
} from "./lib/image-ops";
import CropModal from "./components/CropModal";
import { trackAppEvent, trackProcessSuccess } from "./lib/analytics";
import type { ConvertibleImage, OutputFormat } from "./lib/types";
import WorkspaceFileDrop from "./components/WorkspaceFileDrop";

function formatCountLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

const isDistribution = window.location.hostname === "miniapps.tr";

export default function App() {
  const logoUrl = `${import.meta.env.BASE_URL}assets/image-format-converter-logo.svg`;
  const [images, setImages] = useState<ConvertibleImage[]>([]);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [outputFormat, setOutputFormat] = useState<OutputFormat>("jpg");
  const [toast, setToast] = useState<string | null>(null);
  const loadMoreRef = useRef<HTMLInputElement | null>(null);
  const [cropModal, setCropModal] = useState<{ imageId: string; src: string; naturalWidth: number; naturalHeight: number } | null>(null);

  const heicCount = useMemo(
    () => images.filter((image) => /\.(heic|heif)$/i.test(image.fileName)).length,
    [images]
  );

  async function handleFilesSelected(files: File[]) {
    const supportedFiles = files.filter((file) => isSupportedImageFile(file));

    if (supportedFiles.length === 0) {
      setToast("Desteklenen dosya bulunamadı. JPG, PNG, WebP, GIF, BMP veya HEIC deneyin.");
      return;
    }

    try {
      setLoading(true);
      const loadedImages = await Promise.all(supportedFiles.map((file) => loadConvertibleImage(file)));
      setImages((current) => [...current, ...loadedImages]);

      if (supportedFiles.length !== files.length) {
        setToast("Bazı dosyalar desteklenmediği için atlandı.");
      }
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Görseller hazırlanamadı.");
    } finally {
      setLoading(false);
    }
  }

  function handleCropRequest(id: string) {
    const image = images.find((img) => img.id === id);
    if (!image) return;
    setCropModal({ imageId: id, src: image.thumbnail, naturalWidth: image.width, naturalHeight: image.height });
  }

  function handleCropConfirm(x: number, y: number, width: number, height: number) {
    if (!cropModal) return;
    setImages((prev) =>
      prev.map((img) =>
        img.id === cropModal.imageId ? { ...img, crop: { enabled: true, x, y, width, height } } : img
      )
    );
    setCropModal(null);
  }

  async function handleDownload() {
    if (!images.length) return;

    try {
      setExporting(true);
      const entries = await Promise.all(
        images.map(async (image) => ({
          blob: await convertImage(image, outputFormat, image.crop),
          fileName: buildOutputFileName(image, outputFormat),
        }))
      );

      if (entries.length === 1) {
        const [entry] = entries;
        downloadBlob(entry.blob, entry.fileName);
      } else {
        await downloadAsZip(entries, `converted-${outputFormat}.zip`);
      }

      trackProcessSuccess({
        process_type: "convert",
        export_format: outputFormat,
        file_count: entries.length,
      });
      trackAppEvent("export_download", {
        export_format: entries.length === 1 ? outputFormat : "zip",
        file_count: entries.length,
      });
      setToast(`${formatCountLabel(entries.length, "görsel", "görsel")} ${outputFormat.toUpperCase()} olarak hazırlandı.`);
    } catch (error) {
      trackAppEvent("process_error", {
        process_type: "convert",
        error_code: "conversion_failed",
        error_stage: "export",
      });
      setToast(error instanceof Error ? error.message : "Dönüştürme tamamlanamadı.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <main className="converter-shell">
      <header className="app-header">
        <img className="brand-logo" src={logoUrl} alt="Image Format Converter" />
      </header>

      {images.length === 0 ? (
        <section className="hero-panel">
          <div className="hero-copy">
            <h2>Görselleri farklı formata dönüştür.</h2>
            <p>Tek dosyayı indir, çoklu dosyayı ZIP olarak al.</p>
          </div>

          <DropZone busy={loading} onFilesSelected={handleFilesSelected} />
        </section>
      ) : (
        <WorkspaceFileDrop
          disabled={loading || exporting}
          title="Görselleri eklemek için bırak"
          onFilesDropped={(files) => void handleFilesSelected(files)}
        >
          <input
            ref={loadMoreRef}
            type="file"
            accept={IMAGE_INPUT_ACCEPT}
            multiple
            hidden
            disabled={loading || exporting}
            onChange={(event) => {
              const nextFiles = Array.from(event.target.files ?? []);
              if (nextFiles.length > 0) {
                void handleFilesSelected(nextFiles);
              }
              event.currentTarget.value = "";
            }}
          />

          <div className="workspace-toolbar">
            <div className="workspace-toolbar-copy">
              <h2>Dönüştür ve indir.</h2>

              <div className="workspace-summary">
                <span className="summary-pill">
                  <strong>{images.length}</strong>
                  <span>dosya hazır</span>
                </span>
                <span className="summary-pill">
                  <strong>{heicCount}</strong>
                  <span>HEIC / HEIF</span>
                </span>
              </div>
            </div>

            <div className="workspace-toolbar-panel">
              <div className="workspace-toolbar-actions">
                <button type="button" className="ghost-button" disabled={loading || exporting} onClick={() => loadMoreRef.current?.click()}>
                  + Görsel Ekle
                </button>

                <select
                  aria-label="Çıktı formatı"
                  value={outputFormat}
                  disabled={loading || exporting}
                  onChange={(event) => setOutputFormat(event.target.value as OutputFormat)}
                >
                  <option value="jpg">JPG</option>
                  <option value="png">PNG</option>
                  <option value="webp">WebP</option>
                </select>
                <button type="button" className="primary-button" disabled={loading || exporting} onClick={() => void handleDownload()}>
                  {exporting ? "Dönüştürülüyor..." : "İndir"}
                </button>
              </div>
              {outputFormat === "jpg" && <p>JPG çıktısında saydam alanlar beyaz olur.</p>}
            </div>
          </div>

          <div className="workspace-main">
            <ImageGrid
              images={images}
              onCropRequest={handleCropRequest}
              onRemove={(id) => setImages((current) => current.filter((image) => image.id !== id))}
              disabled={loading || exporting}
            />
          </div>
        </WorkspaceFileDrop>
      )}

      {cropModal && (
        <CropModal
          src={cropModal.src}
          naturalWidth={cropModal.naturalWidth}
          naturalHeight={cropModal.naturalHeight}
          onConfirm={handleCropConfirm}
          onCancel={() => setCropModal(null)}
        />
      )}

      <Toast message={toast} onClose={() => setToast(null)} />
      {isDistribution && (
        <footer className="miniapps-footer">
          <a href="https://miniapps.tr" aria-label="miniapps.tr">
            <img
              src={`${import.meta.env.BASE_URL}assets/miniapps-logo-dark.svg`}
              alt="miniapps.tr"
              className="miniapps-footer-logo"
            />
          </a>
        </footer>
      )}
    </main>
  );
}
