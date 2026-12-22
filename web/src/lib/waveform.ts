/** 把整段音訊縮成固定數量的峰值（0–1），取所有聲道中最大的一個。 */
export function computePeaks(source: Pick<AudioBuffer, 'length' | 'numberOfChannels' | 'getChannelData'>, buckets: number): Float32Array {
  const count = Math.max(1, Math.min(buckets, source.length));
  const peaks = new Float32Array(count);
  for (let channel = 0; channel < source.numberOfChannels; channel++) {
    const samples = source.getChannelData(channel);
    for (let bucket = 0; bucket < count; bucket++) {
      const end = Math.floor(((bucket + 1) * source.length) / count);
      let peak = peaks[bucket];
      for (let at = Math.floor((bucket * source.length) / count); at < end; at++) {
        const level = Math.abs(samples[at]);
        if (level > peak) peak = level;
      }
      peaks[bucket] = peak;
    }
  }
  return peaks;
}

/** 上下對稱的波形輪廓，座標系為寬 peaks.length、高 -1 到 1。無聲處保留細線，看得出音訊還在。 */
export function waveformPath(peaks: Float32Array): string {
  const height = (peak: number) => Math.min(1, Math.max(0.01, peak)).toFixed(3);
  const top = Array.from(peaks, (peak, at) => `L${at + 0.5} -${height(peak)}`);
  const bottom = Array.from(peaks, (peak, at) => `L${at + 0.5} ${height(peak)}`).reverse();
  return `M0 0${top.join('')}L${peaks.length} 0${bottom.join('')}Z`;
}

export function formatTime(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  const minutes = Math.floor(tenths / 600);
  return `${minutes}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
}
