import { useEffect, useRef, useState } from 'react';
import { MIN_CLIP_SEC, setTrimEdge, type ClipTrim } from '../lib/video-merge-plan';
import { Modal } from './Modal';
import { NumberField } from './NumberField';
import { RangeSelector } from './RangeSelector';

interface TrimDialogProps {
  file: File;
  durationSec: number;
  /** 目前保留的範圍；null 是整部。 */
  trim: ClipTrim | null;
  onApply: (trim: ClipTrim | null) => void;
  onClose: () => void;
}

/** 少於這個差距就當作沒有剪。 */
const WHOLE_TOLERANCE_SEC = 0.05;

/** 選擇一部影片要保留的範圍。 */
export function TrimDialog({ file, durationSec, trim, onApply, onClose }: TrimDialogProps) {
  const total = Math.floor(durationSec * 100) / 100;
  const [range, setRange] = useState<ClipTrim>(trim ?? { startSec: 0, endSec: total });
  const [url, setUrl] = useState<string>();
  const [unplayable, setUnplayable] = useState(false);
  const [playing, setPlaying] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const film = useRef<HTMLCanvasElement>(null);
  const { startSec, endSec } = range;
  const span = Math.min(MIN_CLIP_SEC, total);

  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);

  // 畫不出來時只是少了參考畫面，仍然可以選範圍。
  useEffect(() => {
    const job = new AbortController();
    void import('../lib/video-merge')
      .then(({ drawFilmstrip }) => (job.signal.aborted ? undefined : drawFilmstrip(file, film.current!, durationSec, job.signal)))
      .catch(() => undefined);
    return () => job.abort();
  }, [file, durationSec]);

  // 播放器回報時間的間隔太長，自己逐格檢查才會準時停下。
  useEffect(() => {
    if (!playing) return;
    let request = requestAnimationFrame(function check() {
      const video = player.current;
      if (video && video.currentTime >= endSec) video.pause();
      else request = requestAnimationFrame(check);
    });
    return () => cancelAnimationFrame(request);
  }, [playing, endSec]);

  /** 改了範圍就把畫面移到剛改的那一端，看得到剪在哪裡。 */
  function select(next: ClipTrim) {
    const rounded = { startSec: Number(next.startSec.toFixed(2)), endSec: Number(next.endSec.toFixed(2)) };
    setRange(rounded);
    const video = player.current;
    if (!video) return;
    video.pause();
    video.currentTime = rounded.startSec !== startSec ? rounded.startSec : rounded.endSec;
  }

  function play() {
    const video = player.current!;
    video.currentTime = startSec;
    setPlaying(true);
    video.play().catch(() => setPlaying(false));
  }

  const setToCurrent = (edge: 'start' | 'end') => setRange(setTrimEdge(range, edge, player.current!.currentTime, total));
  const isWhole = startSec <= WHOLE_TOLERANCE_SEC && endSec >= total - WHOLE_TOLERANCE_SEC;

  return (
    <Modal title="剪頭尾" subtitle={file.name} closeLabel="關閉剪頭尾視窗" onClose={onClose} keepOpen>
      {unplayable ? (
        <p className="muted" role="status">這個瀏覽器無法預覽這部影片，但仍然可以剪。請參考下方的畫面，或直接輸入秒數。</p>
      ) : (
        <video ref={player} className="trim-video" src={url} controls playsInline preload="auto" aria-label="影片預覽"
          onLoadedMetadata={({ currentTarget: video }) => {
            // 影像解不開時不會有錯誤，只有寬高是 0。
            if (!video.videoWidth) setUnplayable(true);
            else if (startSec > 0) video.currentTime = startSec;
          }}
          onError={() => { if (url) setUnplayable(true); }}
          onPause={() => setPlaying(false)} />
      )}
      <RangeSelector duration={total} start={startSec} end={endSec} minSeconds={span}
        onChange={(start, end) => select({ startSec: start, endSec: end })}>
        <canvas ref={film} className="trim-film" aria-hidden="true" />
      </RangeSelector>
      <div className="trim-fields">
        <NumberField id="trim-start" label="開始秒數" decimals={2} value={startSec} min={0} max={Number((endSec - span).toFixed(2))}
          onChange={(value) => select({ startSec: value, endSec })} />
        <NumberField id="trim-end" label="結束秒數" decimals={2} value={endSec} min={Number((startSec + span).toFixed(2))} max={total}
          onChange={(value) => select({ startSec, endSec: value })} />
        {!unplayable && <>
          <button type="button" className="btn btn--secondary" onClick={() => setToCurrent('start')}>從目前畫面開始</button>
          <button type="button" className="btn btn--secondary" onClick={() => setToCurrent('end')}>到目前畫面結束</button>
          <button type="button" className="btn btn--secondary trim-fields__play" onClick={() => (playing ? player.current!.pause() : play())}>
            {playing ? '■ 停止' : '▶ 播放選取的片段'}
          </button>
        </>}
      </div>
      <footer className="modal__foot">
        {trim && <button type="button" className="btn btn--ghost" onClick={() => onApply(null)}>恢復整部</button>}
        <button type="button" className="btn btn--secondary" onClick={onClose}>取消</button>
        <button type="button" className="btn btn--primary" onClick={() => onApply(isWhole ? null : range)}>套用</button>
      </footer>
    </Modal>
  );
}
