import type { CapturePort } from '@/ports'
import type { GeoPoint } from '@/domain/types'
import { compressImageBlob, extractFrame } from '@/adapters/visionMedia'
import {
  beginRecordingCheckpoint,
  deleteRecordingCheckpoint,
  updateRecordingCheckpoint,
  writeRecordingChunk,
} from '@/adapters/recordingCheckpoint'

// PWA capture adapter (PRD §7.3 "WebSpeech+getUserMedia"): mic via getUserMedia,
// live STT preview via WebSpeech, recording via MediaRecorder. Whisper final-quality
// STT is SttPort (deferred — cloud/BYOK). stopAudio returns the recorded blob; the
// store persists it via StoragePort.saveMedia (OPFS, PRD §7.2). Seed audio parts have
// no blob → detail player shows static/disabled.

// chinese-s2t 简繁映射字典（gzip ~6kB）改动态导入：仅录音用到，不进主包。
// startAudio 启动路径预加载并缓存模块级引用——WebSpeech onresult 是同步回调（不可 await），
// 回调里直接读 chineseMod；极端情况未加载完成（import 失败）→ 退回原文不转，行为同原静态导入。
let chineseMod: (typeof import('chinese-s2t'))['default'] | null = null
let chinesePromise: Promise<void> | null = null
function ensureChinese(): Promise<void> {
  if (chineseMod) return Promise.resolve()
  if (!chinesePromise) {
    chinesePromise = import('chinese-s2t')
      .then((m) => { chineseMod = m.default })
      .catch(() => { chinesePromise = null }) // 失败不留毒：下次 startAudio 重试；本次 onresult 退回原文
  }
  return chinesePromise
}

let stream: MediaStream | null = null
let recorder: MediaRecorder | null = null
// 录音波形抽头：AudioContext + AnalyserNode 挂在 mic stream 上（不接 destination，
// 只读频谱），供 UI 画真实采样波形。PWA-only 增强，失败不影响录音主链路。
let audioCtx: AudioContext | null = null
let micAnalyser: AnalyserNode | null = null
let recognition: SpeechRecognitionLike | null = null
let chunks: Blob[] = []
let startedAt = 0
// Per-chunk durability writer. The MP4/WebM clusters stay in memory for the normal
// stop path; the same bytes are written sequentially to OPFS for force-kill recovery.
let checkpointWriter: {
  sessionId: string
  nextSeq: number
  written: number
  failed: boolean
  chain: Promise<void>
} | null = null

// Camera + gallery state (Wave 2 capture redesign). The adapter owns the MediaStream
// so the port stays the only entry point for capture; the screen passes a <video>
// element for live preview. Photo/video both land as 'video' EntryParts (photos → durationSec=0).
let camStream: MediaStream | null = null
let camPreview: HTMLVideoElement | null = null
let camRecorder: MediaRecorder | null = null
let camChunks: Blob[] = []
let camStartedAt = 0
let camFacing: 'user' | 'environment' = 'environment'

// WebSpeech is vendor-prefixed and absent from standard TS DOM lib.
interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: (ev: { resultIndex: number; results: ArrayLike<{ isFinal: boolean } & ArrayLike<{ transcript: string }>> }) => void
  onerror: () => void
  start(): void
  stop(): void
}
function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as { SpeechRecognition?: (new () => SpeechRecognitionLike); webkitSpeechRecognition?: (new () => SpeechRecognitionLike) }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

// PWA-only 增强出口：录音中的频谱 analyser（startAudio 建立 / stopAudio 释放）。
// 不进 CapturePort——波形是 PWA 适配器的附加能力，Capacitor 适配器无此概念；
// UI 层判空降级（null → CSS 假条波形），port 契约保持干净。
export function getMicAnalyser(): AnalyserNode | null {
  return micAnalyser
}

// Q6 采集压缩包可测 seam：图片 blob 出口归一化（长边 ≤1024 JPEG，与 VLM classify 同
// 参数——AI 看到的与库存的一致）。决策表（钉死）：
//   压缩成功且 compressed.size < raw.size → { blob: compressed, mime: 'image/jpeg' }
//   压缩成功但不更小 / 压缩失败（null）  → 原始直通。**压缩永不丢媒体。**
export async function normalizeImageBlob(raw: Blob, mime: string): Promise<{ blob: Blob; mime: string }> {
  const compressed = await compressImageBlob(raw)
  if (compressed && compressed.size < raw.size) return { blob: compressed, mime: 'image/jpeg' }
  return { blob: raw, mime }
}

export const webCapture: CapturePort = {
  async hasMicPermission() {
    try {
      const p = await navigator.permissions?.query({ name: 'microphone' } as unknown as PermissionDescriptor)
      return p?.state === 'granted'
    } catch {
      return false
    }
  },

  async requestMicPermission() {
    if (!navigator.mediaDevices?.getUserMedia) return false
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true })
      s.getTracks().forEach((t) => t.stop())
      return true
    } catch {
      return false
    }
  },

  async getLocation(): Promise<GeoPoint | null> {
    if (!('geolocation' in navigator)) return null
    return new Promise<GeoPoint | null>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => resolve(null), // denied/timeout → 不阻断采集，条目无 location
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 },
      )
    })
  },

  async startAudio({ onInterim, onFinal, checkpoint }) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('mic-unavailable')
    // t2s 字典预加载与 getUserMedia 并行——权限弹窗期间加载，不增启动延迟。
    const chineseReady = ensureChinese()
    // getUserMedia throws NotAllowedError (denied) / NotFoundError (no mic) / SecurityError (insecure context).
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })

    chunks = []
    checkpointWriter = null
    startedAt = Date.now()
    if (typeof MediaRecorder !== 'undefined') {
      try {
        recorder = new MediaRecorder(stream)
        const mime = recorder.mimeType || 'audio/webm'
        if (checkpoint) {
          const writer = { sessionId: checkpoint.sessionId, nextSeq: 0, written: 0, failed: false, chain: Promise.resolve() }
          if (beginRecordingCheckpoint({ ...checkpoint, mime })) checkpointWriter = writer
          recorder.ondataavailable = (e) => {
            if (e.data.size <= 0) return
            chunks.push(e.data)
            if (checkpointWriter !== writer || writer.failed) return
            const seq = writer.nextSeq++
            const chunk = e.data
            writer.chain = writer.chain.then(async () => {
              let lastError: unknown
              for (let attempt = 0; attempt < 2 && !writer.failed; attempt++) {
                try {
                  await writeRecordingChunk(writer.sessionId, seq, chunk)
                  writer.written = seq + 1
                  updateRecordingCheckpoint(writer.sessionId, {
                    chunkCount: writer.written,
                    durationSec: Math.max(0.1, (Date.now() - startedAt) / 1000),
                    updatedAt: Date.now(),
                  })
                  return
                } catch (error) {
                  lastError = error
                }
              }
              writer.failed = true
              console.error('[webCapture] recording checkpoint write failed', lastError)
            })
          }
        } else {
          recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data) }
        }
        // timeslice=1000ms：强制 dataavailable 周期性触发，产出合法多 Cluster webm。
        // 不传 timeslice 时 MediaRecorder 只在 stop 时吐单个 Cluster，Segment/Cluster 尺寸
        // 字段写成无效 EBML —— 短录音尚能解析，但 >~60s 的录音产出的 webm 容器结构性损坏，
        // 后端 ffmpeg 报「invalid as first byte of an EBML number / exceeds containing master
        // element」转码失败 → STT 空 → classify「条目无文本」→ 条目 failed（2026-07-29 实锤：
        // 1:20 录音两次全挂、50s 成功）。timeslice 后每秒一个合法 Cluster，ffmpeg 稳定转码。
        recorder.start(1000)
      } catch (e) {
        // L2: MediaRecorder 构造失败（Safari MIME 边界等）→ 释放已 getUserMedia 的 mic stream 免泄漏
        // （否则 throw 传播到 store catch 只设 recording:false，stopAudio 早返不发 track.stop → mic 灯长亮）。
        // 降级：WebSpeech live 预览仍可用（独立于 stream），stopAudio 返 blob=undefined（transcript-only）。
        console.error('[webCapture] MediaRecorder construction failed', e)
        if (checkpointWriter) {
          void deleteRecordingCheckpoint(checkpointWriter.sessionId)
          checkpointWriter = null
        }
        stream?.getTracks().forEach((t) => t.stop())
        stream = null
        recorder = null
      }
    } else if (checkpoint) {
      const writer = { sessionId: checkpoint.sessionId, nextSeq: 0, written: 0, failed: false, chain: Promise.resolve() }
      if (beginRecordingCheckpoint({ ...checkpoint, mime: 'audio/webm' })) checkpointWriter = writer
    }

    // 波形抽头：建立 analyser 供 getMicAnalyser() 读取。失败静默——波形降级为 CSS 假条。
    // （stream 可能因上方 MediaRecorder 降级路径被置 null，此时跳过抽头。）
    try {
      if (stream) {
        audioCtx = new AudioContext()
        const source = audioCtx.createMediaStreamSource(stream)
        micAnalyser = audioCtx.createAnalyser()
        micAnalyser.fftSize = 256
        micAnalyser.smoothingTimeConstant = 0.75
        source.connect(micAnalyser)
      }
    } catch {
      audioCtx = null
      micAnalyser = null
    }

    const Ctor = getSpeechRecognitionCtor()
    if (Ctor) {
      // 挂 onresult 前确保 t2s 字典就绪（onresult 是同步回调，不可在其内 await）。
      await chineseReady
      recognition = new Ctor()
      recognition.lang = 'zh-CN'
      recognition.continuous = true
      recognition.interimResults = true
      // WebSpeech 在部分系统上忽略 lang='zh-CN' 仍输出繁体（引擎回退系统语种），统一 t2s 转简体。
      recognition.onresult = (ev) => {
        // 字典未加载完成（import 失败极端路径）→ 退回原文不转。
        const t2s: (str: string) => string = chineseMod ? chineseMod.t2s : (str) => str
        let interim = ''
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i]
          if (r.isFinal) onFinal?.(t2s(r[0].transcript))
          else interim += r[0].transcript
        }
        if (interim) onInterim?.(t2s(interim))
      }
      recognition.onerror = () => { /* swallow; recording continues without live preview */ }
      try { recognition.start() } catch { /* already running or unsupported */ }
    }
  },

  async stopAudio() {
    const durationSec = Math.max(0.1, (Date.now() - startedAt) / 1000)
    const stoppingWriter = checkpointWriter
    try { recognition?.stop() } catch { /* noop */ }
    recognition = null
    let blob: Blob | undefined
    let mime = 'audio/webm'
    if (recorder && recorder.state !== 'inactive') {
      // D5: capture the MIME here (recorder.mimeType is live) so the store can persist
      // it on the AudioPart — OPFS round-trip would otherwise lose it (extension-less ref).
      mime = recorder.mimeType || 'audio/webm'
      blob = await new Promise<Blob | undefined>((resolve) => {
        recorder!.onstop = () => {
          resolve(chunks.length > 0 ? new Blob(chunks, { type: mime }) : undefined)
        }
        recorder!.stop()
      })
    }
    // The final dataavailable event precedes onstop in MediaRecorder. Drain the
    // sequential chunk queue before returning so the closing cluster is durable too.
    if (stoppingWriter) {
      await stoppingWriter.chain
      updateRecordingCheckpoint(stoppingWriter.sessionId, {
        durationSec,
        chunkCount: stoppingWriter.written,
        updatedAt: Date.now(),
      })
    }
    stream?.getTracks().forEach((t) => t.stop())
    const ref = stoppingWriter ? `audio-${stoppingWriter.sessionId}` : `audio-${crypto.randomUUID()}`
    recorder = null
    stream = null
    chunks = []
    checkpointWriter = null
    micAnalyser = null
    void audioCtx?.close().catch(() => { /* noop */ })
    audioCtx = null
    return { ref, durationSec, blob, mime }
  },

  async startCamera({ preview, facingMode = 'environment', withAudio = true }) {
    // Release any prior camera session before opening a new one (e.g. switching facing mode).
    await webCapture.stopCamera()
    if (!navigator.mediaDevices?.getUserMedia) return false
    try {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode, width: { ideal: 1280 } },
        audio: withAudio,
      })
    } catch {
      camStream = null
      return false
    }
    camFacing = facingMode
    camPreview = preview ?? null
    if (camPreview) {
      // Live preview: attach stream and play. muted so iOS autoplay policy doesn't block.
      camPreview.srcObject = camStream
      camPreview.muted = true
      try { await camPreview.play() } catch { /* play() can reject if not user-gesture-synced; frames still render once playing */ }
    }
    return true
  },

  async capturePhoto() {
    if (!camStream || !camPreview) return null
    const vw = camPreview.videoWidth || 720
    const vh = camPreview.videoHeight || 1280
    const canvas = document.createElement('canvas')
    canvas.width = vw
    canvas.height = vh
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    // Mirror selfie when front-facing so the saved photo matches what the user saw.
    if (camFacing === 'user') { ctx.translate(vw, 0); ctx.scale(-1, 1) }
    ctx.drawImage(camPreview, 0, 0, vw, vh)
    const blob: Blob | null = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.9),
    )
    if (!blob) return null
    // Q6：同 pickMedia 图片分支的归一化 seam（部分设备 4K 流原帧可达数 MB）。
    const { blob: outBlob, mime } = await normalizeImageBlob(blob, blob.type)
    return { ref: `photo-${crypto.randomUUID()}`, blob: outBlob, mime }
  },

  async startVideo() {
    if (!camStream) throw new Error('camera-not-running')
    camChunks = []
    if (typeof MediaRecorder === 'undefined') throw new Error('recorder-unsupported')
    // Pick a mimeType the browser will actually record; fall back to default.
    // mp4-first matches the proven video-probe.html harness — iOS Safari only records mp4,
    // desktop Chrome (>=111) supports both, older Chrome falls through to webm.
    const candidates = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
    const mimeType = candidates.find((t) => MediaRecorder.isTypeSupported?.(t)) ?? ''
    camRecorder = new MediaRecorder(camStream, mimeType ? { mimeType } : undefined)
    camRecorder.ondataavailable = (e) => { if (e.data.size > 0) camChunks.push(e.data) }
    // 同 audio：timeslice 防长视频容器结构性损坏（不传时 >~60s 的 mp4/webm 尺寸字段写坏，
    // 后端/播放器解析失败）。每秒一个合法 fragment。
    camRecorder.start(1000)
    camStartedAt = Date.now()
  },

  async stopVideo() {
    if (!camRecorder || camRecorder.state === 'inactive') return null
    const durationSec = Math.max(0.1, (Date.now() - camStartedAt) / 1000)
    const mime = camRecorder.mimeType || 'video/webm'
    const blob: Blob | undefined = await new Promise<Blob | undefined>((resolve) => {
      camRecorder!.onstop = () => {
        resolve(camChunks.length > 0 ? new Blob(camChunks, { type: mime }) : undefined)
      }
      camRecorder!.stop()
    })
    camRecorder = null
    camChunks = []
    if (!blob) return null
    // Q6 poster：0.1s 抽帧（对齐旧 #t=0.1 首帧观感）；失败缺省不抛，消费方回落 <video #t=0.1>。
    const posterBlob = (await extractFrame(blob, 0.1)) ?? undefined
    return { ref: `video-${crypto.randomUUID()}`, blob, durationSec, mime, posterBlob }
  },

  async stopCamera() {
    try { if (camRecorder && camRecorder.state !== 'inactive') camRecorder.stop() } catch { /* noop */ }
    camRecorder = null
    camChunks = []
    camStream?.getTracks().forEach((t) => t.stop())
    if (camPreview) { try { camPreview.srcObject = null } catch { /* noop */ } }
    camStream = null
    camPreview = null
  },

  async pickMedia() {
    // Hidden file input, single use. Resolves on selection, null on cancel.
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*,video/*'
    input.style.display = 'none'
    document.body.appendChild(input)
    let onFocus: (() => void) | null = null
    const picked = new Promise<globalThis.File | null>((resolve) => {
      let settled = false
      let hardTimer: ReturnType<typeof setTimeout> | undefined
      const done = (v: globalThis.File | null) => {
        if (settled) return
        settled = true
        if (hardTimer) clearTimeout(hardTimer)
        resolve(v)
      }
      input.onchange = () => done(input.files?.[0] ?? null)
      // L3: 移动端文件选择器取消不触发 onchange 也不稳定触发 window.focus → picked 永挂、
      // handleGallery 卡死、input 泄漏 DOM。focus 兜底（桌面取消回焦点）+ 30s 硬超时 backstop（移动取消常无 focus 信号）。
      onFocus = () => { window.setTimeout(() => { if (!input.files?.length) done(null) }, 300) }
      window.addEventListener('focus', onFocus)
      hardTimer = setTimeout(() => done(null), 30_000)
    })
    input.click()
    const file = await picked
    // L3: resolve 后立刻摘 onFocus listener（原 onchange 成功路径不摘，依赖后续 focus 触发清理 → 移动端可能永挂）。
    if (onFocus) window.removeEventListener('focus', onFocus)
    if (input.parentNode) document.body.removeChild(input)
    if (!file) return null
    const kind: 'image' | 'video' = file.type.startsWith('video/') ? 'video' : 'image'
    if (kind === 'image') {
      // Q6 图片归一化：长边 ≤1024 JPEG，仅当压缩成功且更小时替换；否则原图直通。
      const { blob, mime } = await normalizeImageBlob(file, file.type)
      return { ref: `photo-${crypto.randomUUID()}`, blob, kind, durationSec: 0, mime }
    }
    // Probe duration via a detached video element loaded from the blob.
    const durationSec = await new Promise<number>((resolve) => {
      const url = URL.createObjectURL(file)
      const v = document.createElement('video')
      v.preload = 'metadata'
      v.src = url
      // D1 ①：流式封装容器 Chromium 报 duration=Infinity——`Infinity || 0` 得 Infinity
      // （truthy）钳制失效。须 Number.isFinite 判，Infinity/NaN → 0（与 onerror 缺省一致）。
      v.onloadedmetadata = () => { URL.revokeObjectURL(url); resolve(Number.isFinite(v.duration) ? Math.max(0.1, v.duration) : 0) }
      v.onerror = () => { URL.revokeObjectURL(url); resolve(0) }
    })
    // Q6 poster：0.1s 抽帧（对齐旧 #t=0.1 首帧观感）；失败缺省不抛，消费方回落 <video #t=0.1>。
    const posterBlob = (await extractFrame(file, 0.1)) ?? undefined
    return { ref: `video-${crypto.randomUUID()}`, blob: file, kind, durationSec, mime: file.type, posterBlob }
  },
}
