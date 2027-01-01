// Count Layer III samples without decoding another hour of PCM or trusting ID3 duration/bitrate.
const rates = [44_100, 48_000, 32_000]
const mpeg1Kbps = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const mpeg2Kbps = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]

function invalid(): never { throw new Error('MEETING_INVALID_AUDIO') }

/** Accept a complete mono MP3, including the non-seekable output of encodePcmToMp3. */
export function checkMeetingAudio(mp3: Buffer, signal: AbortSignal) {
  let offset = 0
  if (mp3.toString('ascii', 0, 3) === 'ID3') {
    if (mp3.length < 10) invalid()
    // ID3v2 uses four 7-bit bytes, excluding the header and optional v2.4 footer.
    let size = 0
    for (const byte of mp3.subarray(6, 10)) {
      if (byte > 127) invalid()
      size = size * 128 + byte
    }
    offset = size + 10 + (mp3[3] === 4 && (mp3[5] & 16) ? 10 : 0)
  }
  let rate = 0
  let samples = 0
  while (offset < mp3.length) {
    signal.throwIfAborted()
    if (mp3.length - offset === 128 && mp3.toString('ascii', offset, offset + 3) === 'TAG') break
    if (mp3.length - offset < 4) invalid()
    const header = mp3.readUInt32BE(offset)
    const version = (header >>> 19) & 3
    const layer = (header >>> 17) & 3
    const mode = (header >>> 6) & 3
    if (header >>> 21 !== 0x7ff || version === 1 || layer !== 1 || mode !== 3) invalid()
    const hz = rates[(header >>> 10) & 3] / (version === 3 ? 1 : version === 2 ? 2 : 4)
    const kbps = (version === 3 ? mpeg1Kbps : mpeg2Kbps)[(header >>> 12) & 15]
    if (!hz || !kbps || (rate && rate !== hz)) invalid()
    rate = hz
    const frameSamples = version === 3 ? 1152 : 576
    offset += Math.floor(frameSamples * kbps * 125 / hz) + ((header >>> 9) & 1)
    if (offset > mp3.length) invalid()
    samples += frameSamples
    // The PCM producer must enforce 3600 s before encoding. LAME adds delay and final frame padding.
    if (samples > 3600 * rate + 1105 + frameSamples - 1) throw new Error('MEETING_TOO_LONG')
  }
  if (!samples) invalid()
}
