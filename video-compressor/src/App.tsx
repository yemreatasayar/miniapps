import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CompressPanel from "./components/CompressPanel";
import CutPanel from "./components/CutPanel";
import DropZone from "./components/DropZone";
import ProgressPanel from "./components/ProgressPanel";
import ResultPanel from "./components/ResultPanel";
import Toast from "./components/Toast";
import { useLang } from "./lib/LangContext";
import { trackAppEvent, trackProcessSuccess } from "./lib/analytics";
import { isWebCodecsDebugForced, loadFFmpeg, NativeHelperUnavailableError, processVideo, processVideoWithNativeHelper, terminateFFmpeg, WasmMemoryLimitError } from "./lib/ffmpeg-service";
import type { LoadedVideo, ProcessSettings, ProcessStatus, VideoFormat } from "./lib/types";

const SETTINGS_KEY = "video-compressor.settings";

type StoredSettings = Omit<ProcessSettings, "segments">;

const DEFAULT_STORED: StoredSettings = {
  outputFormat: "mp4",
  videoCrf: 28,
  includeAudio: true,
  audioBitrate: "128",
};

const VALID_OUTPUT_FORMATS = new Set<VideoFormat>(["original", "mp4", "webm", "mov"]);
const VALID_AUDIO_BITRATES = new Set<StoredSettings["audioBitrate"]>(["64", "128", "192"]);

function normalizeStoredSettings(settings: Partial<StoredSettings>): StoredSettings {
  return {
    outputFormat: VALID_OUTPUT_FORMATS.has(settings.outputFormat as VideoFormat)
      ? settings.outputFormat as VideoFormat
      : DEFAULT_STORED.outputFormat,
    videoCrf: typeof settings.videoCrf === "number" && Number.isFinite(settings.videoCrf)
      ? Math.min(40, Math.max(16, Math.round(settings.videoCrf)))
      : DEFAULT_STORED.videoCrf,
    includeAudio: typeof settings.includeAudio === "boolean"
      ? settings.includeAudio
      : DEFAULT_STORED.includeAudio,
    audioBitrate: VALID_AUDIO_BITRATES.has(settings.audioBitrate as StoredSettings["audioBitrate"])
      ? settings.audioBitrate as StoredSettings["audioBitrate"]
      : DEFAULT_STORED.audioBitrate,
  };
}

function readStoredSettings(): StoredSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_STORED;
    return normalizeStoredSettings({ ...DEFAULT_STORED, ...(JSON.parse(raw) as Partial<StoredSettings>) });
  } catch {
    return DEFAULT_STORED;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
  return `${value.toFixed(1)} ${units[i]}`;
}

async function getVideoMetadata(file: File): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    const url = URL.createObjectURL(file);
    v.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve({
        duration: isFinite(v.duration) ? v.duration : 0,
        width: v.videoWidth || 0,
        height: v.videoHeight || 0,
      });
    };
    v.onerror = () => { URL.revokeObjectURL(url); resolve({ duration: 0, width: 0, height: 0 }); };
    v.src = url;
  });
}

const isDistribution = typeof window !== "undefined" && window.location.hostname === "miniapps.tr";

export default function App() {
  const { t } = useLang();
  const logoUrl = `${import.meta.env.BASE_URL}assets/video-compressor-logo.svg`;
  const miniappsLogoUrl = `${import.meta.env.BASE_URL}assets/miniapps-logo-dark.svg`;

  const [loadedVideo, setLoadedVideo] = useState<LoadedVideo | null>(null);
  const [settings, setSettings] = useState<ProcessSettings>(() => ({
    ...readStoredSettings(),
    segments: [],
  }));
  const [status, setStatus] = useState<ProcessStatus>({ kind: "idle" });
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewProgress, setPreviewProgress] = useState(0);
  const [previewPlaybackError, setPreviewPlaybackError] = useState(false);
  const resultRef = useRef<HTMLDivElement | null>(null);
  const fileRequestRef = useRef(0);
  useEffect(() => {
    if (status.kind !== "success") return;
    resultRef.current?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      block: "start",
    });
  }, [status.kind]);
  const [toast, setToast] = useState<string | null>(null);

  const isBusy = previewBusy || status.kind === "loading-ffmpeg" || status.kind === "processing";

  useEffect(() => {
    setPreviewUrl(null);
    setPreviewPlaybackError(false);
  }, [settings, loadedVideo]);

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  useEffect(() => {
    const { segments: _, ...toStore } = settings;
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(toStore));
  }, [settings]);

  useEffect(() => {
    return () => {
      if (status.kind === "success") URL.revokeObjectURL(status.outputUrl);
    };
  }, [status]);

  const fileSummary = useMemo(() => {
    if (!loadedVideo) return t.waiting;
    const dur = loadedVideo.duration > 0 ? ` · ${loadedVideo.duration.toFixed(1)}s` : "";
    return `${formatBytes(loadedVideo.fileSize)}${dur}`;
  }, [loadedVideo, t]);

  const hasCuts = useMemo(() => {
    if (!loadedVideo) return false;
    const segs = settings.segments;
    return segs.length > 1 ||
      (segs.length === 1 && (segs[0].start > 0.1 || segs[0].end < loadedVideo.duration - 0.1));
  }, [settings.segments, loadedVideo]);

  function handleSettingsChange(nextSettings: ProcessSettings) {
    if (isBusy || (
      nextSettings.outputFormat === settings.outputFormat &&
      nextSettings.videoCrf === settings.videoCrf &&
      nextSettings.includeAudio === settings.includeAudio &&
      nextSettings.audioBitrate === settings.audioBitrate &&
      nextSettings.segments === settings.segments
    )) return;

    setSettings(nextSettings);
    if (status.kind === "success") setStatus({ kind: "idle" });
  }

  const handleFileSelected = useCallback(async (file: File) => {
    if (!file.type.startsWith("video/")) {
      setToast(t.notVideoFile);
      return;
    }
    const request = ++fileRequestRef.current;
    const { duration, width, height } = await getVideoMetadata(file);
    if (request !== fileRequestRef.current) return;
    const previewUrl = URL.createObjectURL(file);

    setLoadedVideo({ file, fileName: file.name, fileSize: file.size, duration, width, height, previewUrl });
    setSettings(prev => ({
      ...prev,
      segments: [{ id: crypto.randomUUID(), start: 0, end: Math.max(duration, 0.1) }],
    }));
    setStatus({ kind: "idle" });
  }, [t]);

  async function handleProcess() {
    if (!loadedVideo) return;
    try {
      const label = hasCuts ? t.processingSegments : t.processingVideo;
      setStatus({ kind: "processing", progress: 0, label });

      // Debug: `?engine=webcodecs` in the URL skips the native helper so we
      // can validate the WebCodecs path against the same local environment
      // without restarting the helper daemon.
      if (!isWebCodecsDebugForced()) {
        try {
          const { blob, fileName } = await processVideoWithNativeHelper(
            loadedVideo,
            settings,
            p => setStatus({ kind: "processing", progress: p, label })
          );
          const outputUrl = URL.createObjectURL(blob);
          setStatus({ kind: "success", outputUrl, outputFileName: fileName, outputSize: blob.size });
          trackProcessSuccess({
            process_type: hasCuts ? "trim_compress" : "compress",
            export_format: settings.outputFormat,
            input_size_kb: Math.max(1, Math.round(loadedVideo.fileSize / 1024)),
            output_size_kb: Math.max(1, Math.round(blob.size / 1024)),
          });
          return;
        } catch (nativeError) {
          if (!(nativeError instanceof NativeHelperUnavailableError)) {
            throw nativeError;
          }
        }
      }

      setStatus({ kind: "loading-ffmpeg", progress: 0 });
      await loadFFmpeg(p => setStatus({ kind: "loading-ffmpeg", progress: p }));

      setStatus({ kind: "processing", progress: 0, label });
      const { blob, fileName } = await processVideo(
        loadedVideo,
        settings,
        p => setStatus({ kind: "processing", progress: p, label })
      );
      const outputUrl = URL.createObjectURL(blob);
      setStatus({ kind: "success", outputUrl, outputFileName: fileName, outputSize: blob.size });
      trackProcessSuccess({
        process_type: hasCuts ? "trim_compress" : "compress",
        export_format: settings.outputFormat,
        input_size_kb: Math.max(1, Math.round(loadedVideo.fileSize / 1024)),
        output_size_kb: Math.max(1, Math.round(blob.size / 1024)),
      });
    } catch (error) {
      const message = error instanceof WasmMemoryLimitError
        ? t.memoryError
        : error instanceof Error ? error.message : t.processFailed;
      setStatus({ kind: "error", message });
      setToast(message);
      trackAppEvent("process_error", {
        process_type: hasCuts ? "trim_compress" : "compress",
        error_code: error instanceof WasmMemoryLimitError ? "memory_limit" : "process_failed",
        error_stage: "process",
      });
    }
  }

  async function handlePreview() {
    if (!loadedVideo || isBusy) return;
    const segment = [...settings.segments]
      .filter((item) => item.end - item.start > 0.1)
      .sort((a, b) => a.start - b.start)[0];
    if (!segment) return;

    const previewSettings = {
      ...settings,
      segments: [{ ...segment, end: Math.min(segment.end, segment.start + 5) }],
    };
    setPreviewUrl(null);
    setPreviewPlaybackError(false);
    setPreviewBusy(true);
    setPreviewProgress(0);
    try {
      let output: { blob: Blob; fileName: string };
      if (isWebCodecsDebugForced()) {
        await loadFFmpeg(() => {});
        output = await processVideo(loadedVideo, previewSettings, setPreviewProgress);
      } else {
        try {
          output = await processVideoWithNativeHelper(loadedVideo, previewSettings, setPreviewProgress);
        } catch (error) {
          if (!(error instanceof NativeHelperUnavailableError)) throw error;
          await loadFFmpeg(() => {});
          output = await processVideo(loadedVideo, previewSettings, setPreviewProgress);
        }
      }
      setPreviewUrl(URL.createObjectURL(output.blob));
    } catch (error) {
      setToast(error instanceof Error ? error.message : t.previewUnavailable);
    } finally {
      setPreviewBusy(false);
    }
  }

  function handleReset() {
    if (isBusy) terminateFFmpeg();
    if (status.kind === "success") URL.revokeObjectURL(status.outputUrl);
    if (loadedVideo) URL.revokeObjectURL(loadedVideo.previewUrl);
    setLoadedVideo(null);
    setStatus({ kind: "idle" });
  }

  const canProcess = loadedVideo && !isBusy && status.kind !== "success";

  return (
    <main className="video-compressor-shell">
      <header className="saas-header">
        <img className="brand-logo" src={logoUrl} alt="Video Compressor" />
      </header>

      {!loadedVideo ? (
        <section className="hero-panel">
          <div className="hero-copy">
            <h1 className="hero-title">
              {t.heroTitle.map((line) => (
                <span key={line}>{line}</span>
              ))}
            </h1>
            <p className="hero-description">{t.heroDesc}</p>
            <div className="hero-stats">
              <div className="hero-stat">
                <strong>{t.stat1Title}</strong>
                <span>{t.stat1Desc}</span>
              </div>
              <div className="hero-stat">
                <strong>{t.stat2Title}</strong>
                <span>{t.stat2Desc}</span>
              </div>
              <div className="hero-stat">
                <strong>{t.stat3Title}</strong>
                <span>{t.stat3Desc}</span>
              </div>
            </div>
          </div>
          <div className="hero-side">
            <DropZone onFileSelected={handleFileSelected} loading={isBusy} />
          </div>
        </section>
      ) : (
        <>
          <section className="hero-panel hero-panel-loaded">
            <div className="hero-copy">
              <h1>{loadedVideo.fileName}</h1>
              <p className="hero-description">{fileSummary}</p>
            </div>
            <div className="hero-actions hero-actions-loaded">
              <button type="button" className="hero-secondary" onClick={handleReset} disabled={isBusy}>
                {t.changeVideo}
              </button>
              {canProcess ? (
                <button type="button" className="hero-primary" onClick={() => void handleProcess()}>
                  {t.processBtn}
                </button>
              ) : null}
            </div>
          </section>

          <section className="workspace-grid">
            <div className="workspace-feedback">
              {isBusy && (status.kind === "loading-ffmpeg" || status.kind === "processing") ? (
                <ProgressPanel status={status} />
              ) : null}

              {status.kind === "success" ? (
                <div ref={resultRef} className="result-anchor" role="status">
                <ResultPanel
                  outputUrl={status.outputUrl}
                  outputFileName={status.outputFileName}
                  outputSize={status.outputSize}
                  originalSize={loadedVideo.fileSize}
                  onDownload={() => trackAppEvent("export_download", { export_format: settings.outputFormat, file_count: 1 })}
                  onReset={handleReset}
                />
                </div>
              ) : null}

              {status.kind === "error" ? (
                <div className="status-banner is-error">{status.message}</div>
              ) : null}
            </div>

            <CutPanel video={loadedVideo} settings={settings} onSettingsChange={handleSettingsChange} disabled={isBusy} />

            <div className="settings-summary-grid">
              <CompressPanel
                settings={settings}
                onSettingsChange={handleSettingsChange}
                onProcess={() => void handleProcess()}
                canProcess={Boolean(canProcess)}
                disabled={isBusy}
              />
              <section className="workspace-section info-card summary-panel">
                <section className="compression-preview" aria-labelledby="compression-preview-title">
                  <div className="section-header">
                    <div>
                      <h2 id="compression-preview-title">{t.previewTitle}</h2>
                      <p>{t.previewDescription}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="hero-secondary compression-preview-button"
                    onClick={() => void handlePreview()}
                    disabled={isBusy || settings.segments.every((segment) => segment.end - segment.start <= 0.1)}
                  >
                    {previewBusy ? `${Math.round(previewProgress * 100)}%` : t.previewButton}
                  </button>
                  {previewUrl && (
                    <video
                      className="video-preview compression-preview-player"
                      controls
                      playsInline
                      aria-label={t.previewTitle}
                      src={previewUrl}
                      onError={() => setPreviewPlaybackError(true)}
                    />
                  )}
                  {previewPlaybackError && (
                    <p className="status-banner is-error compression-preview-error" role="status">
                      {t.previewPlaybackUnavailable}
                    </p>
                  )}
                </section>
                <div className="section-header">
                  <div><h2>{t.summaryTitle}</h2><p>{fileSummary}</p></div>
                </div>
                <div className="detail-list">
                  <div className="detail-item"><span>{t.sizeLabel}</span><strong>{formatBytes(loadedVideo.fileSize)}</strong></div>
                  <div className="detail-item"><span>{t.durationLabel}</span><strong>{loadedVideo.duration > 0 ? `${loadedVideo.duration.toFixed(1)}s` : "—"}</strong></div>
                  <div className="detail-item"><span>{t.outputFormatSummary}</span><strong>{settings.outputFormat.toUpperCase()}</strong></div>
                  <div className="detail-item"><span>CRF</span><strong>{settings.videoCrf}</strong></div>
                  <div className="detail-item"><span>{t.audioSummaryLabel}</span><strong>{settings.includeAudio ? `${settings.audioBitrate} kbps` : t.audioOff}</strong></div>
                  <div className="detail-item"><span>{t.segmentLabel}</span><strong>{hasCuts ? t.pieceCount(settings.segments.length) : t.fullVideo}</strong></div>
                </div>
              </section>
            </div>
          </section>
        </>
      )}

      <Toast message={toast} onClose={() => setToast(null)} />

      {isDistribution && (
        <footer className="miniapps-footer">
          <a href="https://miniapps.tr" aria-label="miniapps.tr">
            <img src={miniappsLogoUrl} alt="miniapps.tr" className="miniapps-footer-logo" />
          </a>
        </footer>
      )}
    </main>
  );
}
