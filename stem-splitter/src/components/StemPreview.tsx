import { useEffect, useRef, useState } from "react";

type Props = {
  label: string;
  source: string;
  onPlay: (player: HTMLAudioElement) => void;
};

export default function StemPreview({ label, source, onPlay }: Props) {
  const playerRef = useRef<HTMLAudioElement>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const player = playerRef.current;
    return () => player?.pause();
  }, []);

  return (
    <div className="stem-preview">
      <audio
        ref={playerRef}
        aria-label={label}
        controls
        preload="none"
        crossOrigin="anonymous"
        src={source}
        onPlay={(event) => onPlay(event.currentTarget)}
        onError={() => setUnavailable(true)}
      />
      {unavailable && <p className="inline-note" role="status">Bu kanal oynatılamadı.</p>}
    </div>
  );
}
