/** Leitor mínimo de WAV PCM 16 bits / float 32. O navegador decodifica mp3/m4a e manda WAV, então o servidor não precisa de ffmpeg. */
export function readWav(b: Uint8Array): { samples: Float32Array; sampleRate: number } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), tag = (o: number): string => String.fromCharCode(...b.subarray(o, o + 4));
  if (b.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('não é um arquivo WAV');
  let fmt = 0, ch = 0, rate = 0, bits = 0;
  for (let p = 12; p + 8 <= b.length;) {
    const size = v.getUint32(p + 4, true), d = p + 8;
    if (tag(p) === 'fmt ' && d + 16 <= b.length) { fmt = v.getUint16(d, true); ch = v.getUint16(d + 2, true); rate = v.getUint32(d + 4, true); bits = v.getUint16(d + 14, true); }
    if (tag(p) === 'data') {
      const float = fmt === 3 && bits === 32;
      if (!ch || rate < 8000 || rate > 192000 || !(float || (fmt === 1 && bits === 16))) throw new Error('WAV precisa ser PCM 16 bits ou float 32');
      const step = (bits / 8) * ch, n = Math.floor(Math.min(size, b.length - d) / step), out = new Float32Array(n);
      for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < ch; c++) { const o = d + i * step + (c * bits) / 8; s += float ? v.getFloat32(o, true) : v.getInt16(o, true) / 32768; } out[i] = s / ch; }
      return { samples: out, sampleRate: rate };
    }
    p = d + size + (size & 1);
  }
  throw new Error('WAV sem dados');
}
export function writeWav(x: Float32Array, rate: number): Uint8Array {
  const b = new Uint8Array(44 + 2 * x.length), v = new DataView(b.buffer), put = (o: number, s: string): void => { for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i); };
  put(0, 'RIFF'); v.setUint32(4, 36 + 2 * x.length, true); put(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, 2 * rate, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); put(36, 'data'); v.setUint32(40, 2 * x.length, true);
  for (let i = 0; i < x.length; i++) v.setInt16(44 + 2 * i, Math.max(-1, Math.min(1, x[i])) * 32767, true);
  return b;
}
