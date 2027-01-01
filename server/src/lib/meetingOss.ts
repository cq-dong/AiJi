import { randomUUID } from 'node:crypto'
import { Agent } from 'node:https'
import OSS from 'ali-oss'
import { requestLifetime } from './requestLifetime.js'

export interface MeetingBucket {
  region: string
  bucket: string
  accessKeyId: string
  accessKeySecret: string
}

// ali-oss.cancel() only covers multipart uploads. Give each recording its own
// HTTPS agent so cancelling a single PUT also tears down its actual socket.
async function ossCall<T>(
  agent: Agent, parent: AbortSignal, timeoutMs: number, run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  parent.throwIfAborted()
  const lifetime = requestLifetime(parent, timeoutMs)
  const { signal } = lifetime
  try {
    return await new Promise<T>((resolve, reject) => {
      signal.addEventListener('abort', () => {
        agent.destroy()
        reject(signal.reason)
      }, { once: true })
      run(signal).then(resolve, reject)
    })
  } catch {
    signal.throwIfAborted()
    // SDK errors can contain the signature, request headers and even the audio buffer.
    throw new Error('MEETING_OSS_FAILED')
  } finally {
    lifetime.dispose()
  }
}

export async function withMeetingAudio<T>(
  config: MeetingBucket, audio: Buffer, signal: AbortSignal, recognize: (url: string) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted()
  const httpsAgent = new Agent({ keepAlive: false })
  const options = { ...config, secure: true, authorizationV4: true, httpsAgent }
  let client: OSS
  try { client = new OSS(options) }
  catch { throw new Error('MEETING_OSS_FAILED') }
  const key = `meeting/${randomUUID()}.mp3`
  const remove = async () => {
    // An interrupted PUT might already have committed. DELETE is idempotent and
    // must have its own deadline, independent of cancellation of the caller.
    const cleanup = new AbortController()
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await ossCall(httpsAgent, cleanup.signal, 5_000, () => client.delete(key, { timeout: 5_000 }))
        return
      } catch { /* Never mask the recognition result or log SDK data. */ }
    }
    console.warn('[meeting] temporary object cleanup failed')
  }
  let attempted = false
  try {
    const { acl } = await ossCall(httpsAgent, signal, 10_000, () =>
      client.getBucketACL(config.bucket, { timeout: 10_000 }))
    signal.throwIfAborted()
    if (acl !== 'private') throw new Error('MEETING_BUCKET_NOT_PRIVATE')
    attempted = true
    await ossCall(httpsAgent, signal, 90_000, async upload => {
      await client.put(key, audio, {
        mime: 'audio/mpeg', timeout: 90_000, headers: { 'x-oss-object-acl': 'private' },
      })
      // Guard against a late successful write after an abort raced the first DELETE.
      if (upload.aborted) await remove()
    })
    signal.throwIfAborted()
    const signed = await ossCall(httpsAgent, signal, 5_000, () => client.signatureUrlV4('GET', 900, {}, key))
    signal.throwIfAborted()
    const prefix = `https://${config.bucket}.${config.region}.aliyuncs.com/${key}?`
    if (!signed.startsWith(prefix) || !new URL(signed).searchParams.get('x-oss-signature')) {
      throw new Error('MEETING_OSS_FAILED')
    }
    return await recognize(signed)
  } finally {
    if (attempted) await remove()
    httpsAgent.destroy()
  }
}
