export const AUDIO_CLASSES = ['SFX', 'Ambient', 'Music', 'UI', 'Voice'];

export function parseWavMetadata(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 44 || view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) {
    throw new Error('Tệp WAV hỏng hoặc thiếu RIFF/WAVE header.');
  }
  let offset = 12;
  let format = null;
  let dataSize = null;
  while (offset + 8 <= buffer.byteLength) {
    const id = view.getUint32(offset, false);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (body + size > buffer.byteLength) throw new Error('Chunk WAV vượt ngoài kích thước tệp.');
    if (id === 0x666d7420 && size >= 16) {
      format = { encoding: view.getUint16(body, true), channels: view.getUint16(body + 2, true), sampleRate: view.getUint32(body + 4, true), byteRate: view.getUint32(body + 8, true), bitsPerSample: view.getUint16(body + 14, true) };
    } else if (id === 0x64617461) { dataSize = size; var dataOffset = body; }
    offset = body + size + (size % 2);
  }
  if (!format || !dataSize || !format.byteRate || !format.channels) throw new Error('WAV thiếu fmt/data chunk hợp lệ.');
  const duration = dataSize / format.byteRate;
  return { ...format, dataOffset, dataSize, duration, codec: format.encoding === 1 ? 'PCM' : format.encoding === 3 ? 'IEEE float' : `WAV encoding ${format.encoding}` };
}

function analyzePcmWav(buffer, metadata) {
  const view = new DataView(buffer);
  const bytesPerSample = metadata.bitsPerSample / 8;
  const totalSamples = Math.floor(metadata.dataSize / bytesPerSample);
  const stride = Math.max(1, Math.ceil(totalSamples / 1_000_000));
  const readSample = (index) => {
    const offset = metadata.dataOffset + index * bytesPerSample;
    if (metadata.encoding === 3 && metadata.bitsPerSample === 32) return view.getFloat32(offset, true);
    if (metadata.bitsPerSample === 8) return (view.getUint8(offset) - 128) / 128;
    if (metadata.bitsPerSample === 16) return view.getInt16(offset, true) / 32768;
    if (metadata.bitsPerSample === 24) {
      let value = view.getUint8(offset) | (view.getUint8(offset + 1) << 8) | (view.getUint8(offset + 2) << 16);
      if (value & 0x800000) value |= 0xff000000;
      return value / 8388608;
    }
    if (metadata.bitsPerSample === 32) return view.getInt32(offset, true) / 2147483648;
    throw new Error(`WAV PCM ${metadata.bitsPerSample}-bit không được hỗ trợ.`);
  };
  let peak = 0;
  let sumSquares = 0;
  let measured = 0;
  let firstAudible = -1;
  let lastAudible = -1;
  const waveform = Array(128).fill(0);
  for (let index = 0; index < totalSamples; index += stride) {
    const value = Math.max(-1, Math.min(1, readSample(index)));
    const magnitude = Math.abs(value);
    peak = Math.max(peak, magnitude);
    sumSquares += value * value;
    measured += 1;
    if (magnitude > 0.0001) { if (firstAudible < 0) firstAudible = index; lastAudible = index; }
    const bucket = Math.min(127, Math.floor(index / Math.max(1, totalSamples) * 128));
    waveform[bucket] = Math.max(waveform[bucket], magnitude);
  }
  const frames = Math.floor(totalSamples / metadata.channels);
  const frameStride = stride * metadata.channels;
  return {
    peak,
    rms: Math.sqrt(sumSquares / Math.max(1, measured)),
    waveform,
    leadingSilence: firstAudible < 0 ? metadata.duration : firstAudible / frameStride * (stride / metadata.sampleRate),
    trailingSilence: lastAudible < 0 ? metadata.duration : Math.max(0, (frames - Math.floor(lastAudible / metadata.channels)) / metadata.sampleRate),
  };
}

export const audioImporter = {
  id: 'audio-browser',
  types: ['audio'],
  extensions: ['wav', 'mp3', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'webm', 'aiff', 'aif'],
  settingsSchema: {
    class: { type: 'select', options: AUDIO_CLASSES },
    forceMono: { type: 'boolean' },
    normalize: { type: 'boolean' },
    trimSilence: { type: 'boolean' },
    loadType: { type: 'select', options: ['auto', 'decoded', 'streaming'] },
    loop: { type: 'boolean' },
  },
  defaultSettings(usageHint = {}) {
    const audioClass = usageHint.class || 'SFX';
    return { class: audioClass, forceMono: ['SFX', 'Ambient'].includes(audioClass), normalize: false, trimSilence: false, loadType: 'auto', loop: audioClass === 'Music' || audioClass === 'Ambient' };
  },
  accepts(file, head) {
    const bytes = head instanceof Uint8Array ? head : new Uint8Array(head || []);
    return (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WAVE') ||
      (bytes.length >= 4 && String.fromCharCode(...bytes.slice(0, 4)) === 'OggS') ||
      (bytes.length >= 3 && String.fromCharCode(...bytes.slice(0, 3)) === 'ID3') ||
      /\.(wav|mp3|ogg|oga|opus|m4a|aac|flac|webm|aiff?)$/i.test(file?.name || '');
  },
  group(files) { return files.map((file) => [file]); },
  async import(file, settings = {}, context = {}) {
    const buffer = await file.arrayBuffer();
    let metadata;
    if (/\.wav$/i.test(file.name) || context.mimeType === 'audio/wav' || context.mimeType === 'audio/x-wav') {
      metadata = parseWavMetadata(buffer);
      if (![1, 3].includes(metadata.encoding)) throw new Error(`WAV codec không hỗ trợ: ${metadata.codec}.`);
      Object.assign(metadata, analyzePcmWav(buffer, metadata));
    } else {
      const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AudioCtx) throw new Error(`Không có bộ giải mã trình duyệt cho ${file.name}; định dạng này cần AudioContext.`);
      const ctx = new AudioCtx();
      try {
        const decoded = await ctx.decodeAudioData(buffer.slice(0));
        metadata = { duration: decoded.duration, sampleRate: decoded.sampleRate, channels: decoded.numberOfChannels, peak: 0, rms: 0, codec: context.mimeType || file.type || 'browser-decoded' };
        for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
          const data = decoded.getChannelData(channel);
          let peak = 0; let sum = 0;
          for (let i = 0; i < data.length; i += 1) { const v = data[i]; peak = Math.max(peak, Math.abs(v)); sum += v * v; }
          metadata.peak = Math.max(metadata.peak, peak);
          metadata.rms = Math.max(metadata.rms, Math.sqrt(sum / Math.max(1, data.length)));
        }
      } catch (error) {
        throw new Error(`Trình duyệt không giải mã được ${file.name}: ${error.message}`);
      } finally { await ctx.close(); }
    }
    const audioClass = settings.class || (metadata.duration > 30 ? 'Music' : 'SFX');
    const gainOffsetDb = settings.normalize && metadata.peak > 0 ? Math.max(-24, Math.min(24, 20 * Math.log10(0.95 / metadata.peak))) : 0;
    const trimStart = settings.trimSilence ? Math.min(metadata.duration, metadata.leadingSilence || 0) : 0;
    const trimEnd = settings.trimSilence ? Math.min(metadata.duration, metadata.trailingSilence || 0) : 0;
    return { type: 'audio', mimeType: context.mimeType || file.type || 'application/octet-stream', byteLength: buffer.byteLength, ...metadata, originalChannels: metadata.channels, channels: settings.forceMono ? 1 : metadata.channels, class: audioClass, forceMono: Boolean(settings.forceMono), normalize: Boolean(settings.normalize), gainOffsetDb, trimSilence: Boolean(settings.trimSilence), trimStart, trimEnd, trimmedDuration: Math.max(0, metadata.duration - trimStart - trimEnd), loadType: settings.loadType === 'auto' ? (buffer.byteLength > 2 * 1024 * 1024 || metadata.duration > 10 ? 'streaming' : 'decoded') : settings.loadType, loop: Boolean(settings.loop), settings: { ...settings, class: audioClass } };
  },
  analyze(result) { return { duration: result.duration, sampleRate: result.sampleRate, channels: result.channels, peak: result.peak ?? null, rms: result.rms ?? null, ...(Array.isArray(result.waveform) ? { waveform: result.waveform.slice(0, 128) } : {}) }; },
  thumbnail(result) { return { kind: 'waveform', duration: result.duration, channels: result.channels }; },
  validate(result) { return Number.isFinite(result?.duration) && result.duration > 0 ? [] : ['Audio phải có thời lượng lớn hơn 0.']; },
  dispose() {},
};
