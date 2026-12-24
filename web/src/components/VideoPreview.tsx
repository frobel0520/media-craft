import { useState, type ReactNode, type RefObject } from 'react';
import type { Box, Size } from '../lib/crop-box';
import { formatTimestamp, type VideoRotation } from '../lib/video-compress';
import { turnedSize } from '../lib/video-crop';
import { boxStyle } from './AdjustableBox';

interface VideoPreviewProps {
  url: string;
  player: RefObject<HTMLVideoElement | null>;
  /** 讀到影片資訊之前是 null。 */
  size: Size | null;
  durationSec: number;
  rotation: VideoRotation;
  flipH: boolean;
  flipV: boolean;
  hidden: boolean;
  /** 周圍留空間，在畫面外的控制點才不會被切掉。 */
  room: boolean;
  /** 捲動設定時預覽留在上方。 */
  pinned: boolean;
  /** 四周補滿時，補滿後的範圍；座標從轉好方向的畫面左上角算起。 */
  area: Box | null;
  /** 放在影片後面的內容，和 `area` 一樣大。 */
  backdrop?: ReactNode;
  /** 蓋在畫面上的內容，和轉好方向的畫面一樣大。 */
  children?: ReactNode;
  onLoad: (video: HTMLVideoElement) => void;
  onError: () => void;
}

const percent = (value: number, total: number) => `${(value / total) * 100}%`;

/** 影片預覽。轉了方向或蓋了東西時，播放器內建的按鈕會跟著歪掉或被擋住，改用下面這一排。 */
export function VideoPreview({
  url, player, size, durationSec, rotation, flipH, flipV, hidden, room, pinned, area, backdrop, children, onLoad, onError,
}: VideoPreviewProps) {
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const ownControls = !!size && (!!children || !!area || rotation !== 0 || flipH || flipV);
  const frame = size && turnedSize(size, rotation);
  const stage = area ?? frame;

  return (
    <div className={`video-preview ${pinned ? 'video-preview--pinned' : ''}`} hidden={hidden}>
      <div className={`video-player-wrap ${room ? 'video-player-wrap--room' : ''} ${area ? 'video-player-wrap--filled' : ''}`}>
        <div className={`video-frame ${ownControls ? 'video-frame--fit' : ''}`} style={ownControls && stage ? {
          aspectRatio: `${stage.width} / ${stage.height}`,
          maxWidth: `calc(var(--video-height) * ${stage.width / stage.height})`,
        } : undefined}>
          {backdrop}
          <div className="video-frame__picture" style={area && frame ? boxStyle({ ...frame, x: 0 - area.x, y: 0 - area.y }, area) : undefined}>
            <video ref={player} src={url} controls={!ownControls} playsInline className="video-player" aria-label="影片預覽"
              style={ownControls && size && frame ? {
                width: percent(size.width, frame.width),
                height: percent(size.height, frame.height),
                transform: `translate(-50%, -50%) rotate(${rotation}deg) scale(${flipH ? -1 : 1}, ${flipV ? -1 : 1})`,
              } : undefined}
              onLoadedMetadata={({ currentTarget }) => {
                setTime(0);
                setPlaying(false);
                onLoad(currentTarget);
              }}
              onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
              onTimeUpdate={({ currentTarget }) => setTime(currentTarget.currentTime)}
              onError={onError} />
            {children}
          </div>
        </div>
      </div>
      {ownControls && (
        <div className="video-seek">
          <button type="button" className="btn btn--secondary btn--compact" onClick={() => {
            const video = player.current!;
            if (playing) video.pause();
            else video.play().catch(() => setPlaying(false));
          }}>{playing ? '暫停' : '播放'}</button>
          <input type="range" min={0} max={durationSec} step={0.01} value={Math.min(time, durationSec)} aria-label="播放位置"
            aria-valuetext={formatTimestamp(time)} onChange={(event) => {
              const next = Number(event.currentTarget.value);
              setTime(next);
              player.current!.currentTime = next;
            }} />
          <span className="muted">{formatTimestamp(time)}／{formatTimestamp(durationSec)}</span>
        </div>
      )}
    </div>
  );
}
