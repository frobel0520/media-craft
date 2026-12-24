import { useEffect, useRef } from 'react';

/** 由左到右排出影片各個時間的畫面。畫不出來時只是少了參考畫面，仍然可以選範圍。 */
export function Filmstrip({ file, durationSec }: { file: File; durationSec: number }) {
  const film = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const job = new AbortController();
    void import('../lib/video-merge')
      .then(({ drawFilmstrip }) => (job.signal.aborted ? undefined : drawFilmstrip(file, film.current!, durationSec, job.signal)))
      .catch(() => undefined);
    return () => job.abort();
  }, [file, durationSec]);
  return <canvas ref={film} className="trim-film" aria-hidden="true" />;
}
