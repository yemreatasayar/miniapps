import { useEffect, useRef, useState, type ChangeEvent } from "react";
import StemPreview from "./components/StemPreview";
import {
  ApiError,
  cancelSplitJob,
  cancelSplitJobOnUnload,
  fetchBackendHealth,
  fetchJob,
  resolveDownloadUrl,
  startSplitJob,
} from "./lib/api";
import type { BackendHealth, StemUrls } from "./lib/api";
import {
  AUDIO_INPUT_ACCEPT,
  formatBytes,
  formatDuration,
  loadTrack,
} from "./lib/audio";
import { trackAppEvent, trackProcessSuccess } from "./lib/analytics";
import type { LoadedTrack } from "./lib/audio";

type Status = "idle" | "loading" | "ready" | "processing" | "done" | "error";

type HelperViewState =
  | {
      kind: "checking" | "offline" | "issue" | "warmup" | "ready";
      title: string;
      description: string;
      detail?: string;
    };

function getProgressLabel(progress: number): string {
  if (progress < 12) return "Model hazırlanıyor...";
  if (progress < 45) return "Ses katmanları ayrılıyor...";
  if (progress < 80) return "Stem dosyaları işleniyor...";
  return "Çıktılar hazırlanıyor...";
}

function formatApiError(error: unknown): string {
  if (error instanceof ApiError) {
    return error.message;
  }

  if (error instanceof Error) {
    return error.message;
  }

  return "Beklenmeyen bir hata oluştu.";
}

function getHelperViewState(backendHealth: BackendHealth | null, backendError: string): HelperViewState {
  if (!backendHealth) {
    if (backendError) {
      return {
        kind: "offline",
        title: "Yardımcı programa bağlanılamadı",
        description: "MiniApps Stem Helper’ı yükle veya aç, ardından tekrar dene.",
      };
    }

    return {
      kind: "checking",
      title: "Yardımcı program aranıyor",
      description: "Cihazındaki MiniApps Stem Helper kontrol ediliyor.",
    };
  }

  if (!backendHealth.pythonInstalled) {
    return {
      kind: "issue",
      title: "Python runtime hazır değil",
      description: "Python runtime bulunamadı.",
      detail: backendHealth.pythonBin,
    };
  }

  if (!backendHealth.ffmpegInstalled) {
    return {
      kind: "issue",
      title: "FFmpeg runtime hazır değil",
      description: "FFmpeg binary'si bulunamadı.",
      detail: backendHealth.ffmpegBin,
    };
  }

  if (backendHealth.warmup.status === "error") {
    return {
      kind: "issue",
      title: "Local helper çalışıyor ama hazır değil",
      description: "Model warm-up tamamlanamadı.",
      detail: backendHealth.warmup.message,
    };
  }

  if (backendHealth.warmup.status === "pending" || backendHealth.warmup.status === "running") {
    return {
      kind: "warmup",
      title: "Model hazırlanıyor",
      description: "Ses dosyanı seçebilirsin. Model hazır olunca ayırma işlemi açılır.",
    };
  }

  return {
    kind: "ready",
    title: "Yardımcı program hazır",
    description: "Dosya cihazında kalır.",
    detail: backendHealth.warmup.message,
  };
}

function getBackendBadgeLabel(helperViewState: HelperViewState): string {
  switch (helperViewState.kind) {
    case "ready":
      return "Hazır";
    case "warmup":
      return "Isınıyor";
    case "checking":
      return "Aranıyor";
    case "offline":
      return "Yok";
    case "issue":
      return "Hata";
  }
}

const isDistribution = window.location.hostname === "miniapps.tr";
const isEnglish = window.location.pathname.includes("/apps-en/") || document.documentElement.lang === "en";

export default function App() {
  const logoUrl = `${import.meta.env.BASE_URL}assets/stem-splitter-logo.svg`;
  const helperMacDownloadUrl = import.meta.env.VITE_STEM_SPLITTER_HELPER_MAC_URL
    || "https://github.com/yemreatasayar/miniapps/releases/latest/download/stem-helper-macos.zip";
  const helperWindowsDownloadUrl = import.meta.env.VITE_STEM_SPLITTER_HELPER_WINDOWS_URL
    || "https://github.com/yemreatasayar/miniapps/releases/latest/download/stem-helper-windows.zip";
  const windowsInfoLabel = isEnglish ? "Windows info" : "Windows bilgisi";
  const windowsInfoDescription = isEnglish
    ? "On Windows, MiniApps Stem Helper is required to separate stems. Extract the ZIP before running the installer."
    : "Windows'ta stem ayırmak için MiniApps Stem Helper kurulmalıdır. Kurucuyu ZIP'ten çıkardıktan sonra çalıştır.";
  const inputRef = useRef<HTMLInputElement | null>(null);
  const workspaceRef = useRef<HTMLElement | null>(null);
  const [track, setTrack] = useState<LoadedTrack | null>(null);
  const [jobId, setJobId] = useState("");
  const [result, setResult] = useState<{ downloads: StemUrls; previews: StemUrls | null } | null>(null);
  const activePreview = useRef<HTMLAudioElement | null>(null);
  const [progress, setProgress] = useState(0);
  const [progressMessage, setProgressMessage] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [backendError, setBackendError] = useState("");
  const [operationError, setOperationError] = useState("");
  const [backendHealth, setBackendHealth] = useState<BackendHealth | null>(null);
  const [healthCheck, setHealthCheck] = useState(0);
  const isBusy = status === "loading" || status === "processing";
  const helperViewState = getHelperViewState(backendHealth, backendError);
  const canChooseFile = (helperViewState.kind === "ready" || helperViewState.kind === "warmup") && !isBusy;
  const canStartSplit = helperViewState.kind === "ready" && !isBusy && !!track;
  function retryBackendHealth() {
    setBackendHealth(null);
    setBackendError("");
    setHealthCheck((current) => current + 1);
  }

  useEffect(() => {
    let active = true;

    const poll = () => {
      void fetchBackendHealth()
        .then((health) => {
          if (!active) return;
          setBackendHealth(health);
          setBackendError("");
        })
        .catch((error) => {
          if (!active) return;
          setBackendHealth(null);
          setBackendError(formatApiError(error));
        });
    };

    poll();
    const timer = window.setInterval(poll, 3000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [healthCheck]);

  useEffect(() => {
    if (!jobId || status !== "processing") return;

    let active = true;
    let timer: number;
    const poll = async () => {
      try {
        const job = await fetchJob(jobId);
        if (!active) return;

        setProgress(job.progress);
        setProgressMessage(job.progressMessage ?? "");

        if (job.status === "done" && job.downloads) {
          setResult({
            downloads: job.downloads,
            previews: job.previews ?? null,
          });
          setStatus("done");
          trackProcessSuccess({ process_type: "stem_split", export_format: "mp3", file_count: 2 });
          return;
        }

        if (job.status === "error") {
          setOperationError(job.error ?? "Stem separation başarısız oldu.");
          setStatus("error");
          trackAppEvent("process_error", {
            process_type: "stem_split",
            error_code: "job_failed",
            error_stage: "process",
          });
          return;
        }

        timer = window.setTimeout(poll, 1500);
      } catch (error) {
        if (!active) return;
        setOperationError(formatApiError(error));
        setStatus("error");
        trackAppEvent("process_error", {
          process_type: "stem_split",
          error_code: "poll_failed",
          error_stage: "process",
        });
      }
    };

    timer = window.setTimeout(poll, 1500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [jobId, status]);

  useEffect(() => {
    if (!track) return;
    workspaceRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [track]);

  useEffect(() => {
    if (!result) activePreview.current = null;
  }, [result]);

  function handleInputChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) {
      void handleFile(file);
    }
    event.currentTarget.value = "";
  }

  useEffect(() => {
    if (!jobId || status !== "processing") return;

    const handlePageHide = () => {
      cancelSplitJobOnUnload(jobId);
    };

    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handlePageHide);

    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handlePageHide);
    };
  }, [jobId, status]);

  async function handleFile(file: File) {
    try {
      setStatus("loading");
      setOperationError("");
      setResult(null);
      setJobId("");
      setProgress(0);
      setProgressMessage("");
      const loaded = await loadTrack(file);
      setTrack(loaded);
      setStatus("ready");
    } catch (error) {
      setTrack(null);
      setStatus("error");
      setOperationError(formatApiError(error));
      trackAppEvent("process_error", {
        process_type: "stem_load",
        error_code: "load_failed",
        error_stage: "input",
      });
    }
  }

  async function handleSplit() {
    if (!track) return;

    if (helperViewState.kind !== "ready") {
      setOperationError("Stem separation başlatmak için local helper'ın hazır olması gerekiyor.");
      return;
    }

    try {
      setStatus("processing");
      setOperationError("");
      setResult(null);
      setProgress(2);
      setProgressMessage("Stem separation başlatıldı.");
      const nextJob = await startSplitJob(track.file);
      setJobId(nextJob.jobId);
    } catch (error) {
      setStatus("error");
      setOperationError(formatApiError(error));
      trackAppEvent("process_error", {
        process_type: "stem_split",
        error_code: "start_failed",
        error_stage: "process",
      });
    }
  }

  function resetWorkspace() {
    if (jobId && status === "processing") {
      void cancelSplitJob(jobId);
    }
    setTrack(null);
    setResult(null);
    setJobId("");
    setProgress(0);
    setProgressMessage("");
    setOperationError("");
    setStatus("idle");
  }

  function playPreview(player: HTMLAudioElement) {
    if (player.paused || activePreview.current === player) return;
    activePreview.current?.pause();
    activePreview.current = player;
  }

  return (
    <main className="stem-shell">
      <header className="app-header">
        <img className="brand-logo" src={logoUrl} alt="Stem Splitter" />
      </header>
      <input ref={inputRef} type="file" accept={AUDIO_INPUT_ACCEPT} hidden onChange={handleInputChange} />

      {!track ? (
        <section className="hero-panel">
          <div className="hero-copy">
            <h2>Vocal ve instrumental ayır.</h2>
            <p>
              Local helper ile stem çıktıları üret.
            </p>
            <details className="windows-info-inline">
              <summary>{windowsInfoLabel}</summary>
              <span>{windowsInfoDescription}</span>
            </details>
          </div>

          <div
            className={`drop-zone ${isBusy ? "is-loading" : ""} ${canChooseFile ? "" : "is-disabled"}`}
            role={canChooseFile ? "button" : undefined}
            tabIndex={canChooseFile ? 0 : -1}
            onClick={() => {
              if (canChooseFile) inputRef.current?.click();
            }}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              if ((event.key === "Enter" || event.key === " ") && canChooseFile) {
                event.preventDefault();
                if (!event.repeat) inputRef.current?.click();
              }
            }}
            onDragOver={(event) => {
              if (!canChooseFile) return;
              event.preventDefault();
            }}
            onDrop={(event) => {
              if (!canChooseFile) return;
              event.preventDefault();
              const file = event.dataTransfer.files?.[0];
              if (file) {
                void handleFile(file);
              }
            }}
          >
            {helperViewState.kind === "ready" || helperViewState.kind === "warmup" ? (
              <div className="drop-zone-inner">
                <span className={`helper-badge is-${helperViewState.kind}`} role="status">{helperViewState.title}</span>
                <div className="drop-zone-icon" aria-hidden="true">
                  <span>+</span>
                </div>
                <strong>
                  {status === "loading"
                    ? "Track analiz ediliyor..."
                    : status === "processing"
                      ? "Stem separation çalışıyor..."
                      : "Ses dosyası seç veya sürükle"}
                </strong>
                <p>{helperViewState.description}</p>
                <div className="drop-zone-format-row" aria-hidden="true">
                  <span>MP3</span>
                  <span>WAV</span>
                  <span>M4A</span>
                  <span>AAC</span>
                  <span>FLAC</span>
                </div>
              </div>
            ) : (
              <div className="helper-state">
                <div className="helper-message" role="status">
                  <strong>{helperViewState.title}</strong>
                  <p>{helperViewState.description}</p>
                  {helperViewState.detail ? <p className="status-note">{helperViewState.detail}</p> : null}
                </div>
                <div className="helper-actions">
                  <a className="ghost-button helper-link-button" href={helperMacDownloadUrl} download>
                    macOS için indir
                  </a>
                  <a className="ghost-button helper-link-button" href={helperWindowsDownloadUrl} download>
                    Windows için indir
                  </a>
                  <button
                    type="button"
                    className="primary-button"
                    disabled={helperViewState.kind === "checking"}
                    onClick={retryBackendHealth}
                  >
                    Tekrar Dene
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      ) : null}

      {track ? (
        <section ref={workspaceRef} className="workspace-shell">
          <div className="workspace-toolbar">
            <div className="workspace-toolbar-copy">
              <h2>Track hazır.</h2>
              <p>
                Stem separation başlat ve çıktıları indir.
              </p>

              <div className="workspace-summary">
                <span className="summary-pill">
                  <strong>{formatDuration(track.duration)}</strong>
                  <span>süre</span>
                </span>
                <span className="summary-pill">
                  <strong>{track.sampleRate}</strong>
                  <span>sample rate</span>
                </span>
                <span className="summary-pill">
                  <strong>{track.channels}</strong>
                  <span>kanal</span>
                </span>
                <span className="summary-pill">
                  <strong>{getBackendBadgeLabel(helperViewState)}</strong>
                  <span>backend</span>
                </span>
              </div>
            </div>

            <div className="workspace-toolbar-panel">
              <button type="button" className="ghost-button" onClick={() => inputRef.current?.click()} disabled={isBusy}>
                + Yeni Track
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => void handleSplit()}
                disabled={!canStartSplit}
              >
                {status === "processing" ? "Hazırlanıyor..." : helperViewState.kind === "warmup" ? "Warm-up Bekleniyor" : "Stem Ayır"}
              </button>
            </div>
          </div>

          {status === "processing" ? (
            <div className="progress-panel" aria-live="polite">
              <div className="progress-header">
                <div className="progress-heading">
                  <span className="progress-kicker">İşleniyor</span>
                  <strong>{Math.round(progress)}% tamamlandı</strong>
                </div>
                <span className="progress-label">{getProgressLabel(progress)}</span>
              </div>
              <div className="progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}>
                <span className="progress-fill" style={{ width: `${Math.max(6, Math.min(100, progress))}%` }} />
              </div>
            </div>
          ) : null}

          <div className="workspace-grid">
            <article className="surface-card">
              <div className="section-copy">
                <h3>Track bilgisi</h3>
                <p>{track.fileName}</p>
              </div>
              <div className="detail-grid">
                <div>
                  <span>Boyut</span>
                  <strong>{formatBytes(track.fileSize)}</strong>
                </div>
                <div>
                  <span>Süre</span>
                  <strong>{formatDuration(track.duration)}</strong>
                </div>
                <div>
                  <span>Format</span>
                  <strong>{track.file.name.split(".").pop()?.toUpperCase() ?? "AUDIO"}</strong>
                </div>
                <div>
                  <span>Engine</span>
                  <strong>{backendHealth?.model ?? "Demucs"}</strong>
                </div>
                <div>
                  <span>Warm-up</span>
                  <strong>{backendHealth?.warmup.message ?? "Bekleniyor"}</strong>
                </div>
              </div>

              <div className="waveform">
                {track.waveform.map((point, index) => (
                  <span key={`${index}-${point}`} style={{ height: `${Math.max(10, point * 100)}%` }} />
                ))}
              </div>
            </article>

            <article className="surface-card">
              <div className="section-copy">
                <h3>Çıktılar</h3>
                <p>{result ? "Stem dosyaları hazır." : "Henüz başlatılmadı."}</p>
                {result && !result.previews && <p>Kanalları burada dinlemek için MiniApps Stem Helper’ı güncelle.</p>}
              </div>

              <div className="result-list">
                <div className="result-item">
                  <div className="result-item-meta">
                    <strong>Vocals</strong>
                    <span>Ayrılmış vokal</span>
                  </div>
                  <a
                    className={`download-link${result ? "" : " is-disabled"}`}
                    href={result ? resolveDownloadUrl(result.downloads.vocals) : undefined}
                    download
                    onClick={() => result && trackAppEvent("export_download", { export_format: "mp3", file_count: 1, stem_type: "vocals" })}
                  >
                    İndir
                  </a>
                  {result?.previews && (
                    <StemPreview key={result.previews.vocals} source={resolveDownloadUrl(result.previews.vocals)} label="Vokali dinle" onPlay={playPreview} />
                  )}
                </div>

                <div className="result-item">
                  <div className="result-item-meta">
                    <strong>Instrumental</strong>
                    <span>Vokalsiz çıktı</span>
                  </div>
                  <a
                    className={`download-link${result ? "" : " is-disabled"}`}
                    href={result ? resolveDownloadUrl(result.downloads.instrumental) : undefined}
                    download
                    onClick={() => result && trackAppEvent("export_download", { export_format: "mp3", file_count: 1, stem_type: "instrumental" })}
                  >
                    İndir
                  </a>
                  {result?.previews && (
                    <StemPreview key={result.previews.instrumental} source={resolveDownloadUrl(result.previews.instrumental)} label="Enstrümantali dinle" onPlay={playPreview} />
                  )}
                </div>
              </div>

              {operationError ? <p className="inline-note">{operationError}</p> : null}

              <div className="action-row">
                <button type="button" className="ghost-button" onClick={resetWorkspace}>
                  Yeni Başla
                </button>
              </div>
            </article>
          </div>
        </section>
      ) : null}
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
