import { useRef } from "react";
import type { ResizeSettings } from "../lib/types";

type ToolbarProps = {
  imageCount: number;
  selectionCount: number;
  hasRotations: boolean;
  busy: boolean;
  onLoadMore: () => void;
  onDeleteSelected: () => void;
  onApplyRotations: () => void;
  onDownloadSelected: () => void;
  onDownloadAll: () => void;
  onDownloadZipSelected: () => void;
  onDownloadZipAll: () => void;
  resizeSettings: ResizeSettings;
  onResizeSettingsChange: (settings: ResizeSettings) => void;
};

export default function Toolbar({
  imageCount,
  selectionCount,
  hasRotations,
  busy,
  onLoadMore,
  onDeleteSelected,
  onApplyRotations,
  onDownloadSelected,
  onDownloadAll,
  onDownloadZipSelected,
  onDownloadZipAll,
  resizeSettings,
  onResizeSettingsChange,
}: ToolbarProps) {
  const optionsRef = useRef<HTMLDetailsElement>(null);
  const downloadSelection = imageCount > 1 && selectionCount > 0;
  const downloadCount = downloadSelection ? selectionCount : imageCount;
  const allLabel = "Tüm görselleri ZIP olarak indir";
  const downloadLabel = imageCount === 1
    ? "Görseli indir"
    : downloadSelection
      ? downloadCount === 1 ? "Seçilen görseli indir" : "Seçilen görselleri ZIP olarak indir"
      : allLabel;

  function runDownload(action: () => void) {
    if (optionsRef.current?.open) {
      optionsRef.current.open = false;
      optionsRef.current.querySelector("summary")?.focus();
    }
    action();
  }

  return (
    <div className="toolbar">
      <button type="button" onClick={onLoadMore} disabled={busy}>
        Görsel Ekle
      </button>
      <button type="button" onClick={onDeleteSelected} disabled={selectionCount === 0 || busy}>
        Seçilileri Sil
      </button>
      <button type="button" onClick={onApplyRotations} disabled={!hasRotations || busy}>
        Rotasyonu Uygula
      </button>
      <div className="toolbar-resize-group">
        <select
          value={resizeSettings.mode}
          onChange={(event) =>
            onResizeSettingsChange({ ...resizeSettings, mode: event.target.value as ResizeSettings["mode"] })
          }
          disabled={busy}
          aria-label="Resize modu"
        >
          <option value="off">Boyut değiştirme yok</option>
          <option value="width">Genişliğe göre</option>
          <option value="fit">Kutuya sığdır</option>
        </select>

        {resizeSettings.mode !== "off" ? (
          <input
            type="number"
            min={1}
            value={resizeSettings.width}
            onChange={(event) =>
              onResizeSettingsChange({
                ...resizeSettings,
                width: Math.max(1, Number(event.target.value) || 1),
              })
            }
            disabled={busy}
            aria-label="Genişlik"
          />
        ) : null}

        {resizeSettings.mode === "fit" ? (
          <input
            type="number"
            min={1}
            value={resizeSettings.height}
            onChange={(event) =>
              onResizeSettingsChange({
                ...resizeSettings,
                height: Math.max(1, Number(event.target.value) || 1),
              })
            }
            disabled={busy}
            aria-label="Yükseklik"
          />
        ) : null}
      </div>

      <div className="toolbar-download">
        <button
          type="button"
          className="toolbar-primary"
          onClick={() => runDownload(downloadSelection ? onDownloadSelected : onDownloadAll)}
          disabled={busy}
        >
          {imageCount === 1 ? downloadLabel : `${downloadLabel} (${downloadCount})`}
        </button>
        {(downloadSelection || imageCount === 1) && (
          <details className="toolbar-download-options" ref={optionsRef}>
            <summary>İndirme seçenekleri</summary>
            <div className="toolbar-download-items">
              {downloadSelection && (
                <button type="button" disabled={busy} onClick={() => runDownload(onDownloadAll)}>
                  {`${allLabel} (${imageCount})`}
                </button>
              )}
              {downloadCount === 1 && (
                <button type="button" disabled={busy} onClick={() => runDownload(downloadSelection ? onDownloadZipSelected : onDownloadZipAll)}>
                  {downloadSelection ? "Seçilen görseli ZIP olarak indir" : "Görseli ZIP olarak indir"}
                </button>
              )}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
