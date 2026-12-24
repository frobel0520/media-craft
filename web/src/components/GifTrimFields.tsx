import { useEffect, useRef } from 'react';
import type { FrameRange } from '../lib/gif-edit';
import type { GifPlayer } from '../lib/gif-player';
import { NumberField } from './NumberField';
import { RangeSelector } from './RangeSelector';

/** 參考畫面每張大約多寬。 */
const CELL_WIDTH = 64;

/** 由左到右排出 GIF 的畫面；每一格佔一樣的寬度，不看停留多久。 */
function GifStrip({ player }: { player: GifPlayer }) {
  const strip = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = strip.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || !canvas.clientWidth) return;
    const { frames } = player;
    const density = window.devicePixelRatio || 1;
    canvas.width = Math.round(canvas.clientWidth * density);
    canvas.height = Math.round(canvas.clientHeight * density);
    const cells = Math.min(frames.length, Math.max(4, Math.round(canvas.clientWidth / CELL_WIDTH)));
    const width = canvas.width / cells;
    for (let cell = 0; cell < cells; cell++) {
      const { picture } = frames[Math.floor(((cell + 0.5) / cells) * frames.length)]!;
      // 填滿格子，多的部分從中間裁掉。
      const scale = Math.max(width / picture.width, canvas.height / picture.height);
      const [cutWidth, cutHeight] = [width / scale, canvas.height / scale];
      context.drawImage(picture, (picture.width - cutWidth) / 2, (picture.height - cutHeight) / 2, cutWidth, cutHeight, cell * width, 0, width, canvas.height);
    }
  }, [player]);
  return <canvas ref={strip} className="trim-film" aria-hidden="true" />;
}

interface GifTrimFieldsProps {
  player: GifPlayer;
  /** 全部保留時是 null。 */
  range: FrameRange | null;
  disabled: boolean;
  onChange: (range: FrameRange | null) => void;
}

/** 只留下第幾格到第幾格。 */
export function GifTrimFields({ player, range, disabled, onChange }: GifTrimFieldsProps) {
  const count = player.frames.length;
  const { first, end } = range ?? { first: 0, end: count };
  const seconds = player.frames[end - 1]!.endSec - player.frames[first]!.startSec;

  /** 改了哪一端，預覽就停在那一格。 */
  function change(nextFirst: number, nextEnd: number) {
    if (nextFirst === first && nextEnd === end) return;
    player.pause();
    player.show(nextEnd !== end && nextFirst === first ? nextEnd - 1 : nextFirst);
    onChange(nextFirst === 0 && nextEnd === count ? null : { first: nextFirst, end: nextEnd });
  }
  function moveToCurrent(edge: 'first' | 'last') {
    const { index } = player;
    if (edge === 'first') change(index, index < end ? end : count);
    else change(index >= first ? first : 0, index + 1);
  }

  if (count < 2) return <p className="field__hint">這個 GIF 只有一格，不能再剪。</p>;
  return (
    <>
      <RangeSelector duration={count} start={first} end={end} minSeconds={1} disabled={disabled}
        steps={{ small: 1, large: 10 }}
        words={{ start: `第 ${first + 1} 格`, selected: `留下 ${end - first} 格，${seconds.toFixed(2)} 秒`, end: `第 ${end} 格` }}
        onChange={(from, to) => change(Math.round(from), Math.round(to))}>
        <GifStrip player={player} />
      </RangeSelector>
      <fieldset className="trim-fields" disabled={disabled}>
        <NumberField id="gif-trim-first" label="從第幾格開始" value={first + 1} min={1} max={end} onChange={(value) => change(value - 1, end)} />
        <NumberField id="gif-trim-last" label="到第幾格為止" value={end} min={first + 1} max={count} onChange={(value) => change(first, value)} />
        <button type="button" className="btn btn--secondary" onClick={() => moveToCurrent('first')}>從目前這格開始</button>
        <button type="button" className="btn btn--secondary" onClick={() => moveToCurrent('last')}>到目前這格為止</button>
      </fieldset>
      {range && <button type="button" className="btn btn--secondary btn--compact" disabled={disabled} onClick={() => onChange(null)}>保留全部</button>}
    </>
  );
}
