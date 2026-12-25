import { useContext, useState } from 'react';
import { Hero } from './Hero';
import { ModeSwitch } from './ModeSwitch';
import { MovingStickers } from './MovingStickers';
import { StillStickers, type StickersProps } from './StillStickers';
import { CurrentEntry, ToolActive, ToolPane, useEntryMode } from './ToolPane';

const MODES = [
  { id: 'still', title: '靜態貼圖', desc: '照片或手繪圖，也能做表情貼' },
  { id: 'moving', title: '會動的貼圖', desc: '圖片加上動作，或用影片與 GIF' },
] as const;
type Mode = (typeof MODES)[number]['id'];

/** 把照片、手繪圖、影片或 GIF 做成一組貼圖。 */
export default function StickerWorkbench(props: StickersProps) {
  const [mode, setMode] = useState<Mode>('still');
  const active = useContext(ToolActive);
  const entry = useContext(CurrentEntry);
  useEntryMode(MODES, false, setMode);
  return (
    <>
      <Hero tool="sticker" mode={mode}>自動去背、縮放到 LINE、Telegram、WhatsApp 或 Discord 規定的尺寸，打包成 ZIP。</Hero>
      <ModeSwitch label="貼圖種類" modes={MODES} value={mode} onChange={setMode} />
      <ToolPane active={active && mode === 'still'} entry={entry}><StillStickers {...props} /></ToolPane>
      <ToolPane active={active && mode === 'moving'} entry={entry}><MovingStickers /></ToolPane>
    </>
  );
}
