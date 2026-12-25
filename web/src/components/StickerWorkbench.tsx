import { useContext, useState } from 'react';
import { ModeSwitch } from './ModeSwitch';
import { MovingStickers } from './MovingStickers';
import { StillStickers, type StickersProps } from './StillStickers';
import { CurrentEntry, ToolActive, ToolPane, useEntryMode } from './ToolPane';

const MODES = [
  { id: 'still', title: '靜態貼圖', desc: '照片或手繪圖，一組最多 40 張' },
  { id: 'moving', title: '會動的貼圖', desc: '圖片加上動作，或用影片與 GIF' },
] as const;
type Mode = (typeof MODES)[number]['id'];

/** 把照片、手繪圖、影片或 GIF 做成一組 LINE 貼圖。 */
export default function StickerWorkbench(props: StickersProps) {
  const [mode, setMode] = useState<Mode>('still');
  const active = useContext(ToolActive);
  const entry = useContext(CurrentEntry);
  useEntryMode(MODES, false, setMode);
  return (
    <>
      <section className="hero">
        <h1 className="hero__title">LINE 貼圖製作</h1>
        <p className="hero__desc">
          自動去背、縮放到規定的尺寸，打包成可以上傳到 LINE Creators Market 的 ZIP。檔案不會離開你的裝置。
        </p>
      </section>
      <ModeSwitch label="貼圖種類" modes={MODES} value={mode} onChange={setMode} />
      <ToolPane active={active && mode === 'still'} entry={entry}><StillStickers {...props} /></ToolPane>
      <ToolPane active={active && mode === 'moving'} entry={entry}><MovingStickers /></ToolPane>
    </>
  );
}
