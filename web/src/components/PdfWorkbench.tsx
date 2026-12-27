import { useContext, useState } from 'react';
import { Hero } from './Hero';
import { PdfArrange } from './PdfArrange';
import { PdfBookmarks } from './PdfBookmarks';
import { PdfCompare } from './PdfCompare';
import { PdfCompress } from './PdfCompress';
import { PdfCrop } from './PdfCrop';
import { PdfDraw } from './PdfDraw';
import { PdfFill } from './PdfFill';
import { PdfFlatten } from './PdfFlatten';
import { PdfGray } from './PdfGray';
import { PdfHalve } from './PdfHalve';
import { PdfInfo } from './PdfInfo';
import { PdfLongImage } from './PdfLongImage';
import { PdfMarks } from './PdfMarks';
import { PdfMerge } from './PdfMerge';
import { PdfPaper } from './PdfPaper';
import { PdfPick } from './PdfPick';
import { PdfPictures } from './PdfPictures';
import { PdfPoster } from './PdfPoster';
import { PdfProtect } from './PdfProtect';
import { PdfRedact } from './PdfRedact';
import { PdfSeam } from './PdfSeam';
import { PdfSheets } from './PdfSheets';
import { PdfSign } from './PdfSign';
import { PdfSlides } from './PdfSlides';
import { PdfSplit } from './PdfSplit';
import { PdfToImages, type PdfToImagesProps } from './PdfToImages';
import { PdfTables } from './PdfTables';
import { PdfText } from './PdfText';
import { PdfUnlock } from './PdfUnlock';
import { PdfWord } from './PdfWord';
import { CurrentEntry, ToolActive, ToolPane, useEntryMode } from './ToolPane';

const MODES = ([
  'pages', 'pick', 'remove', 'arrange', 'split', 'halve', 'crop', 'paper', 'sheets', 'poster', 'gray', 'compress', 'fill', 'draw', 'sign', 'seam', 'redact', 'number',
  'watermark', 'bookmarks', 'flatten', 'info', 'protect', 'unlock', 'images', 'svg', 'export', 'long', 'text', 'tables', 'word', 'slides', 'pictures', 'compare',
] as const).map((id) => ({ id }));
type Mode = (typeof MODES)[number]['id'];

/** 每件事各有自己的選檔區與操作列，切換時保留原本的檔案。 */
export function PdfWorkbench(props: PdfToImagesProps) {
  const toolActive = useContext(ToolActive);
  const entry = useContext(CurrentEntry);
  const [mode, setMode] = useState<Mode>('pages');
  useEntryMode(MODES, false, setMode);

  return (
    <>
      <Hero tool="pdf" mode={mode} menu="換成其他 PDF 功能">先選要做的事，再加入 PDF。</Hero>
      <ToolPane active={toolActive && mode === 'pages'} entry={entry}><PdfMerge /></ToolPane>
      <ToolPane active={toolActive && mode === 'images'} entry={entry}><PdfMerge only="pictures" /></ToolPane>
      <ToolPane active={toolActive && mode === 'svg'} entry={entry}><PdfMerge only="svg" /></ToolPane>
      <ToolPane active={toolActive && mode === 'pick'} entry={entry}><PdfPick /></ToolPane>
      <ToolPane active={toolActive && mode === 'remove'} entry={entry}><PdfPick remove /></ToolPane>
      <ToolPane active={toolActive && mode === 'arrange'} entry={entry}><PdfArrange /></ToolPane>
      <ToolPane active={toolActive && mode === 'export'} entry={entry}><PdfToImages {...props} /></ToolPane>
      <ToolPane active={toolActive && mode === 'long'} entry={entry}><PdfLongImage {...props} /></ToolPane>
      <ToolPane active={toolActive && mode === 'text'} entry={entry}><PdfText /></ToolPane>
      <ToolPane active={toolActive && mode === 'tables'} entry={entry}><PdfTables /></ToolPane>
      <ToolPane active={toolActive && mode === 'word'} entry={entry}><PdfWord /></ToolPane>
      <ToolPane active={toolActive && mode === 'slides'} entry={entry}><PdfSlides /></ToolPane>
      <ToolPane active={toolActive && mode === 'pictures'} entry={entry}><PdfPictures {...props} /></ToolPane>
      <ToolPane active={toolActive && mode === 'split'} entry={entry}><PdfSplit {...props} /></ToolPane>
      <ToolPane active={toolActive && mode === 'halve'} entry={entry}><PdfHalve /></ToolPane>
      <ToolPane active={toolActive && mode === 'crop'} entry={entry}><PdfCrop /></ToolPane>
      <ToolPane active={toolActive && mode === 'paper'} entry={entry}><PdfPaper /></ToolPane>
      <ToolPane active={toolActive && mode === 'sheets'} entry={entry}><PdfSheets /></ToolPane>
      <ToolPane active={toolActive && mode === 'poster'} entry={entry}><PdfPoster /></ToolPane>
      <ToolPane active={toolActive && mode === 'gray'} entry={entry}><PdfGray /></ToolPane>
      <ToolPane active={toolActive && mode === 'compress'} entry={entry}><PdfCompress /></ToolPane>
      <ToolPane active={toolActive && mode === 'fill'} entry={entry}><PdfFill /></ToolPane>
      <ToolPane active={toolActive && mode === 'draw'} entry={entry}><PdfDraw /></ToolPane>
      <ToolPane active={toolActive && mode === 'sign'} entry={entry}><PdfSign /></ToolPane>
      <ToolPane active={toolActive && mode === 'seam'} entry={entry}><PdfSeam /></ToolPane>
      <ToolPane active={toolActive && mode === 'redact'} entry={entry}><PdfRedact /></ToolPane>
      <ToolPane active={toolActive && mode === 'number'} entry={entry}><PdfMarks kind="number" /></ToolPane>
      <ToolPane active={toolActive && mode === 'watermark'} entry={entry}><PdfMarks kind="watermark" /></ToolPane>
      <ToolPane active={toolActive && mode === 'bookmarks'} entry={entry}><PdfBookmarks /></ToolPane>
      <ToolPane active={toolActive && mode === 'flatten'} entry={entry}><PdfFlatten /></ToolPane>
      <ToolPane active={toolActive && mode === 'info'} entry={entry}><PdfInfo /></ToolPane>
      <ToolPane active={toolActive && mode === 'compare'} entry={entry}><PdfCompare /></ToolPane>
      <ToolPane active={toolActive && mode === 'protect'} entry={entry}><PdfProtect /></ToolPane>
      <ToolPane active={toolActive && mode === 'unlock'} entry={entry}><PdfUnlock /></ToolPane>
    </>
  );
}
