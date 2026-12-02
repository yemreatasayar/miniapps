import { useEffect, useRef, useState } from "react";
import CompareSlider from "./CompareSlider";

type Props = {
  originalUrl: string;
  resultUrl: string;
  onSave: (blob: Blob) => void;
};

export default function RetouchPanel({ originalUrl, resultUrl, onSave }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const originalRef = useRef<HTMLImageElement | null>(null);
  const undoRef = useRef<ImageData | null>(null);
  const drawing = useRef(false);
  const previousPoint = useRef<{ x: number; y: number } | null>(null);
  const [mode, setMode] = useState<"erase" | "restore">("erase");
  const [size, setSize] = useState(30);
  const [zoom, setZoom] = useState(1);
  const [canUndo, setCanUndo] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const ready = aspectRatio !== null;

  useEffect(() => {
    let cancelled = false;
    const original = new Image();
    const result = new Image();
    Promise.all([
      new Promise<void>((resolve, reject) => { original.onload = () => resolve(); original.onerror = reject; original.src = originalUrl; }),
      new Promise<void>((resolve, reject) => { result.onload = () => resolve(); result.onerror = reject; result.src = resultUrl; }),
    ]).then(() => {
      if (cancelled || !canvasRef.current) return;
      const canvas = canvasRef.current;
      canvas.width = result.naturalWidth;
      canvas.height = result.naturalHeight;
      canvas.getContext("2d")?.drawImage(result, 0, 0);
      originalRef.current = original;
      undoRef.current = null;
      setCanUndo(false);
      setAspectRatio(result.naturalWidth / result.naturalHeight);
    }).catch(() => {
      if (!cancelled) setAspectRatio(null);
    });
    return () => { cancelled = true; };
  }, [originalUrl, resultUrl]);

  function undoStroke() {
    if (drawing.current || !canvasRef.current || !undoRef.current) return;
    canvasRef.current.getContext("2d")?.putImageData(undoRef.current, 0, 0);
    undoRef.current = null;
    setCanUndo(false);
  }

  function draw(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current || !canvasRef.current || !originalRef.current) return;
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * canvas.width / rect.width;
    const y = (event.clientY - rect.top) * canvas.height / rect.height;
    const context = canvas.getContext("2d");
    if (!context) return;
    const radius = size * canvas.width / rect.width / 2;
    const previous = previousPoint.current ?? { x, y };
    const steps = Math.max(1, Math.ceil(Math.hypot(x - previous.x, y - previous.y) / Math.max(1, radius / 2)));
    for (let step = 1; step <= steps; step += 1) {
      const px = previous.x + (x - previous.x) * step / steps;
      const py = previous.y + (y - previous.y) * step / steps;
      context.save();
      context.beginPath();
      context.arc(px, py, radius, 0, Math.PI * 2);
      context.clip();
      context.clearRect(px - radius, py - radius, radius * 2, radius * 2);
      if (mode === "restore") context.drawImage(originalRef.current, 0, 0, canvas.width, canvas.height);
      context.restore();
    }
    previousPoint.current = { x, y };
  }

  return (
    <section
      className="workspace-section retouch-panel"
      style={{ "--retouch-aspect-ratio": aspectRatio ?? 4 / 3 } as React.CSSProperties}
      onKeyDown={(event) => {
        if (
          !canUndo || drawing.current || event.defaultPrevented || event.nativeEvent.isComposing ||
          !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "z" ||
          (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest("input, textarea, select")))
        ) return;
        event.preventDefault();
        if (!event.repeat) undoStroke();
      }}
    >
      <h2>Sonucu düzenle</h2>
      <CompareSlider originalUrl={originalUrl} resultUrl={resultUrl} />
      <div className="retouch-controls">
        <div className="retouch-modes" role="group" aria-label="Fırça modu">
          <button type="button" aria-pressed={mode === "erase"} onClick={() => setMode("erase")}>Sil</button>
          <button type="button" aria-pressed={mode === "restore"} onClick={() => setMode("restore")}>Geri getir</button>
        </div>
        <div className="retouch-sliders">
          <label>
            Fırça boyutu <span aria-hidden="true">{size} px</span>
            <input type="range" min="5" max="100" value={size} aria-valuetext={`${size} piksel`} onChange={(event) => setSize(Number(event.target.value))} />
          </label>
          <label>
            Yakınlaştır <span aria-hidden="true">{zoom.toLocaleString("tr-TR")}×</span>
            <input type="range" min="1" max="4" step="0.5" value={zoom} aria-valuetext={`Yüzde ${zoom * 100}`} onChange={(event) => setZoom(Number(event.target.value))} />
          </label>
        </div>
        <div className="retouch-actions">
          <button type="button" className="hero-secondary" disabled={!canUndo} aria-keyshortcuts="Control+Z Meta+Z" onClick={undoStroke}>Son darbeyi geri al</button>
          <button type="button" className="hero-primary" disabled={!ready} onClick={() => canvasRef.current?.toBlob((blob) => { if (blob) onSave(blob); }, "image/png")}>Düzenlemeyi kaydet</button>
        </div>
      </div>
      <div className="retouch-viewport">
        <canvas
          ref={canvasRef}
          style={{ "--retouch-zoom": zoom } as React.CSSProperties}
          aria-label="Düzenleme alanı"
          tabIndex={ready ? 0 : -1}
          onPointerDown={(event) => {
            const canvas = canvasRef.current;
            if (!canvas || !ready) return;
            canvas.focus({ preventScroll: true });
            undoRef.current = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height) ?? null;
            setCanUndo(Boolean(undoRef.current));
            previousPoint.current = null;
            drawing.current = true;
            event.currentTarget.setPointerCapture(event.pointerId);
            draw(event);
          }}
          onPointerMove={draw}
          onPointerUp={() => { drawing.current = false; }}
          onPointerCancel={() => { drawing.current = false; }}
        />
      </div>
    </section>
  );
}
