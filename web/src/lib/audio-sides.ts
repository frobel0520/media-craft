/** 左右聲道怎麼安排。`mono` 把兩邊混在一起；`left`、`right` 只用其中一邊，播放時兩邊都聽得到。 */
export type SoundSides = 'keep' | 'mono' | 'left' | 'right' | 'swap';

export const SOUND_SIDES: ReadonlyArray<{ id: SoundSides; label: string }> = [
  { id: 'keep', label: '維持原本' },
  { id: 'mono', label: '單聲道（左右混合）' },
  { id: 'left', label: '兩邊都用左聲道' },
  { id: 'right', label: '兩邊都用右聲道' },
  { id: 'swap', label: '左右對調' },
];

/** 只處理雙聲道，其他的原樣交回。 */
export function arrangePlanes(planes: Float32Array[], sides: SoundSides): Float32Array[] {
  const [left, right] = planes;
  if (planes.length !== 2 || sides === 'keep') return planes;
  if (sides === 'mono') return [left!.map((value, index) => (value + right![index]!) / 2)];
  if (sides === 'swap') return [right!, left!];
  return [sides === 'left' ? left! : right!];
}

const planesOf = (source: AudioBuffer) => Array.from({ length: source.numberOfChannels }, (_, channel) => source.getChannelData(channel));

export function arrangeSides(source: AudioBuffer, sides: SoundSides): AudioBuffer {
  const planes = planesOf(source);
  const arranged = arrangePlanes(planes, sides);
  if (arranged === planes) return source;
  try {
    const result = new AudioBuffer({ length: source.length, numberOfChannels: arranged.length, sampleRate: source.sampleRate });
    arranged.forEach((plane, channel) => result.getChannelData(channel).set(plane));
    return result;
  } catch {
    throw new Error('這段太長，裝置的記憶體不夠。請先剪短再調整聲道');
  }
}

/** 另一邊比這個比例還小聲（-40 dB）就當作沒有聲音。 */
const SILENT_RATIO = 1e-4;

/** 只有一邊有聲音時，說出是哪一邊。 */
export function onlySide(source: AudioBuffer): 'left' | 'right' | null {
  if (source.numberOfChannels !== 2) return null;
  // 每隔幾個取樣看一次就夠了，長錄音才不會卡住。
  const [left, right] = planesOf(source).map((samples) => {
    let energy = 0;
    for (let at = 0; at < samples.length; at += 7) energy += samples[at]! ** 2;
    return energy;
  }) as [number, number];
  if (right < left * SILENT_RATIO) return 'left';
  return left < right * SILENT_RATIO ? 'right' : null;
}
