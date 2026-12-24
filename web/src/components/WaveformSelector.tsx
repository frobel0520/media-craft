import { useMemo } from 'react';
import type { Span } from '../lib/cuts';
import { computePeaks, waveformPath } from '../lib/waveform';
import { RangeSelector } from './RangeSelector';

interface WaveformSelectorProps {
  source: AudioBuffer;
  start: number;
  end: number;
  cuts: readonly Span[];
  disabled: boolean;
  onChange: (start: number, end: number) => void;
}

const PEAK_COUNT = 600;

export function WaveformSelector({ source, ...range }: WaveformSelectorProps) {
  const path = useMemo(() => waveformPath(computePeaks(source, PEAK_COUNT)), [source]);
  return (
    <RangeSelector duration={source.duration} minSeconds={0.01} {...range}>
      <svg viewBox={`0 -1 ${Math.min(PEAK_COUNT, source.length)} 2`} preserveAspectRatio="none" aria-hidden="true">
        <path d={path} />
      </svg>
    </RangeSelector>
  );
}
