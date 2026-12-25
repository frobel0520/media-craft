import {
  ADTS, BlobSource, FLAC, Input, MATROSKA, MP3, MP4, MPEG_TS, OGG, QTFF, WAVE, WEBM, type InputAudioTrack, type InputVideoTrack, type MetadataTags,
} from 'mediabunny';
import { readMp4Loci, readMp4Note } from './mp4-place';
import { describeCamera, describeLength, describeMoment, describePlace, describeSize, listRows, trimNumber, type FileInfo } from './file-info';

/** 不用套件的「全部格式」：裡面有會去抓其他網址的串流清單。 */
const FORMATS = [MP4, QTFF, WEBM, MATROSKA, MPEG_TS, MP3, WAVE, OGG, FLAC, ADTS];
const CODEC_NAMES: Record<string, string> = {
  avc: 'H.264', hevc: 'H.265（HEVC）', vp8: 'VP8', vp9: 'VP9', av1: 'AV1', prores: 'ProRes',
  aac: 'AAC', mp3: 'MP3', opus: 'Opus', vorbis: 'Vorbis', flac: 'FLAC', ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus', dts: 'DTS', truehd: 'Dolby TrueHD',
  ulaw: 'μ-law', alaw: 'A-law',
};
const CONTAINER_NAMES: Record<string, string> = { 'QuickTime File Format': 'QuickTime（MOV）', Matroska: 'Matroska（MKV）', WAVE: 'WAV', ADTS: 'AAC（ADTS）', 'MPEG Transport Stream': 'MPEG-TS' };

function codecName(codec: string | null): string {
  if (!codec) return '無法辨識的編碼';
  const pcm = codec.match(/^pcm-([suf])(\d+)/);
  return pcm ? `PCM ${pcm[2]} 位元${pcm[1] === 'f' ? '浮點' : ''}` : CODEC_NAMES[codec] ?? codec;
}

const bitrate = (bits: number) => (Number.isFinite(bits) && bits > 0
  ? bits >= 1e6 ? `${trimNumber(bits / 1e6, 1)} Mbps` : `${Math.round(bits / 1000)} kbps` : '');
const channelNames: Record<number, string> = { 1: '單聲道', 2: '立體聲', 6: '5.1 聲道', 8: '7.1 聲道' };

async function describeSound(track: InputAudioTrack): Promise<string> {
  const [codec, rate, channels, stats] = await Promise.all([
    track.getCodec(), track.getSampleRate(), track.getNumberOfChannels(), track.computePacketStats(SAMPLE_PACKETS),
  ]);
  return [codecName(codec), `${trimNumber(rate / 1000, 2)} kHz`, channelNames[channels] ?? `${channels} 聲道`, bitrate(stats.averageBitrate)].filter(Boolean).join(' · ');
}

/** 只看前面這些格就能算出每秒格數與位元率，大檔案不必整個讀完。 */
const SAMPLE_PACKETS = 600;

async function describePicture(track: InputVideoTrack) {
  const [codec, parameter, width, height, hdr, stats] = await Promise.all([
    track.getCodec(), track.getCodecParameterString(), track.getDisplayWidth(), track.getDisplayHeight(), track.hasHighDynamicRange(), track.computePacketStats(SAMPLE_PACKETS),
  ]);
  return {
    size: describeSize(width, height),
    fps: Number.isFinite(stats.averagePacketRate) && stats.packetCount > 1 ? trimNumber(stats.averagePacketRate, 2) : '',
    codec: [codecName(codec), parameter].filter(Boolean).join(' · '),
    rate: bitrate(stats.averageBitrate),
    hdr,
  };
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** 手機把座標寫成「+25.0339+121.5645+010/」。 */
export function parsePlace(value: string): string {
  const found = value.match(/^([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)/);
  return found ? describePlace(Number(found[1]), Number(found[2])) : '';
}

/** 拍攝或錄製的時間；沒有設定時間的檔案會寫 1904 或 1970 年。音樂的日期是發行日，不是錄製時間。 */
const recordedAt = ({ creationTime, date }: MetadataTags, isVideo: boolean): Date | null => (
  [creationTime, isVideo ? date : null].find((moment) => moment && moment.getFullYear() > 1980) ?? null);

/** 只讀影片與聲音檔的拍攝時間。 */
export async function readRecordedAt(file: File): Promise<Date | null> {
  const input = new Input({ source: new BlobSource(file), formats: FORMATS });
  try {
    const [tags, videos] = await Promise.all([input.getMetadataTags(), input.getVideoTracks()]);
    return recordedAt(tags, videos.length > 0);
  } finally {
    input.dispose();
  }
}

async function readShot(file: File, tags: MetadataTags, isVideo: boolean) {
  const { raw = {} } = tags;
  const find = (...keys: string[]) => keys.map((key) => text(raw[key])).find(Boolean) ?? '';
  const moment = recordedAt(tags, isVideo);
  return {
    time: moment && describeMoment(moment),
    place: parsePlace(find('com.apple.quicktime.location.ISO6709', '©xyz') || await readMp4Note(file, '©xyz') || await readMp4Loci(file)),
    camera: describeCamera(
      find('com.apple.quicktime.make', 'com.android.manufacturer', '©mak') || await readMp4Note(file, '©mak'),
      find('com.apple.quicktime.model', 'com.android.model', '©mod') || await readMp4Note(file, '©mod'),
    ),
  };
}

/** 讀影片與聲音檔的規格；看不懂的格式丟出錯誤。 */
export async function describeMedia(file: File): Promise<FileInfo> {
  const input = new Input({ source: new BlobSource(file), formats: FORMATS });
  try {
    const [format, videos, audios, seconds, tags] = await Promise.all([
      input.getFormat(), input.getVideoTracks(), input.getAudioTracks(), input.computeDuration(), input.getMetadataTags().catch((): MetadataTags => ({})),
    ]);
    const [video, audio] = [videos[0], audios[0]];
    // 這種格式的時間不是從 0 開始。
    const start = format === MPEG_TS ? await input.getFirstTimestamp() : 0;
    if (!video && !audio) throw new Error('檔案裡沒有畫面，也沒有聲音');
    const [picture, sound] = await Promise.all([video && describePicture(video), audio && describeSound(audio)]);
    const shot = await readShot(file, tags, !!video);
    const cover = tags.images?.[0];
    return {
      rows: listRows([
        ['格式', CONTAINER_NAMES[format.name] ?? format.name],
        ['長度', describeLength(seconds - start)],
        ['尺寸', picture?.size],
        ['每秒格數', picture?.fps],
        ['影像編碼', picture?.codec],
        ['影像位元率', picture?.rate],
        ['HDR', picture?.hdr && '是'],
        ['聲音', sound ?? '沒有聲音'],
        ['音軌', audios.length > 1 && `${audios.length} 軌`],
        [video ? '拍攝時間' : '錄製時間', shot.time],
        ['拍攝地點', shot.place],
        ['相機', shot.camera],
        ['標題', text(tags.title)],
        ['演出者', text(tags.artist)],
        ['專輯', text(tags.album)],
        ['年份', !video && tags.date && String(tags.date.getUTCFullYear())],
        ['類型', text(tags.genre)],
        ['封面', cover && '有'],
      ]),
      ...((shot.place || shot.camera) && { privacy: [shot.place && '拍攝地點', shot.camera && '相機'].filter(Boolean).join('、') }),
      ...(video && { cleanup: 'convert-video' as const }),
    };
  } finally {
    input.dispose();
  }
}
