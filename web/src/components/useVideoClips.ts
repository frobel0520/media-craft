import { useEffect, useRef, useState } from 'react';
import { clipSeconds, describeMergeProblem, type ClipTrim } from '../lib/video-merge-plan';
import type { VideoInfo } from '../lib/video-problem';

export interface VideoClip {
  id: number;
  file: File;
  info: VideoInfo;
  /** null 是整部。 */
  trim: ClipTrim | null;
}

interface Options<Clip extends VideoClip> {
  max: number;
  /** 除了基本資訊，每部還要讀什麼或預設什麼。 */
  complete: (clip: VideoClip) => Clip | Promise<Clip>;
  /** 清單改了，先前的結果不能再用。 */
  onChange: (note: string) => void;
  onError: (message: string) => void;
}

/** 剪的範圍改了，縮圖也要換。 */
export const clipKey = ({ id, trim }: VideoClip) => (trim ? `${id}:${trim.startSec}-${trim.endSec}` : String(id));

/** 好幾部影片的清單：讀取資訊、剪頭尾與縮圖。 */
export function useVideoClips<Clip extends VideoClip>({ max, complete, onChange, onError }: Options<Clip>) {
  const [clips, setClips] = useState<Clip[]>([]);
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null);
  const nextId = useRef(0);
  /** 取消或離開後，先前的工作就不能再更新畫面。 */
  const run = useRef(0);
  const thumbnails = useRef(new Map<string, string>());

  useEffect(() => () => {
    run.current++;
    for (const url of thumbnails.current.values()) URL.revokeObjectURL(url);
    thumbnails.current.clear();
  }, []);

  function replace(next: Clip[], note = '') {
    const kept = new Set(next.map(clipKey));
    for (const [key, url] of thumbnails.current) {
      if (kept.has(key)) continue;
      URL.revokeObjectURL(url);
      thumbnails.current.delete(key);
    }
    setClips(next);
    onChange(note);
  }

  async function add(files: File[]) {
    if (clips.length + files.length > max) return onError(`最多 ${max} 部影片`);
    const current = ++run.current;
    const added: Clip[] = [];
    const problems: string[] = [];
    onError('');
    for (const [index, file] of files.entries()) {
      setReading({ done: index, total: files.length });
      const info = await import('../lib/video-fast').then(({ inspectVideo }) => inspectVideo(file)).catch(() => null);
      if (run.current !== current) return;
      const problem = describeMergeProblem(info);
      if (problem || !info) {
        problems.push(`${file.name}：${problem}`);
        continue;
      }
      const clip = await complete({ id: ++nextId.current, file, info, trim: null });
      if (run.current !== current) return;
      added.push(clip);
    }
    setReading(null);
    if (added.length > 0) replace([...clips, ...added]);
    onError(problems.join('\n'));
  }

  function trim(id: number, range: ClipTrim | null) {
    const index = clips.findIndex((clip) => clip.id === id);
    const before = clips[index]!;
    if (before.trim?.startSec === range?.startSec && before.trim?.endSec === range?.endSec) return;
    const after = { ...before, trim: range };
    replace(clips.map((clip) => (clip.id === id ? after : clip)),
      range ? `第 ${index + 1} 部剪成 ${clipSeconds(after).toFixed(1)} 秒` : `第 ${index + 1} 部已恢復整部`);
  }

  async function thumbnail(clip: Clip, isWanted: () => boolean) {
    const key = clipKey(clip);
    const ready = thumbnails.current.get(key);
    if (ready) return ready;
    const url = await import('../lib/video-merge').then(({ videoThumbnail }) => videoThumbnail(clip.file, clip.trim, isWanted));
    if (url) thumbnails.current.set(key, url);
    return url;
  }

  function stopReading() {
    run.current++;
    setReading(null);
  }

  return { clips, reading, add, replace, trim, thumbnail, stopReading };
}
