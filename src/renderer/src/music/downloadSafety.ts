/** 下载完整性校验：错误页/试听片段不能进入本地曲库。 */
import { audioExtFromMime, looksLikeErrorPayload, sniffAudioExt } from '../../../shared/audioFormat'
import { probeDuration } from './id3'

export function validateDownloadHeader(
  bytes: Uint8Array,
  contentType?: string
): { ext: string } {
  if (bytes.byteLength === 0) throw new Error('音频内容为空')
  if (bytes.byteLength < 16 * 1024) throw new Error('文件太小，可能只拿到试听片段或错误页')
  if (looksLikeErrorPayload(contentType, bytes)) {
    throw new Error('音源返回了错误页而非音频（链接可能已失效）')
  }
  return { ext: sniffAudioExt(bytes) || audioExtFromMime(contentType) }
}

/** 下载后核对真实时长与标称时长，拦截 10~30 秒试听片段伪装整曲。 */
export async function validateDownloadDuration(
  bytes: Uint8Array,
  contentType: string | undefined,
  fileName: string,
  expectedDuration: number
): Promise<void> {
  if (!Number.isFinite(expectedDuration) || expectedDuration < 30) return
  const type = contentType || 'audio/mpeg'
  const actual = await probeDuration(new File([bytes as unknown as BlobPart], fileName, { type }))
  if (!actual) return // 容器无法识别时不误杀，交给播放器判断
  const shortLimit = Math.min(expectedDuration * 0.6, expectedDuration - 15)
  if (actual < shortLimit) {
    throw new Error(
      `只拿到 ${Math.round(actual)} 秒试听片段（完整 ${expectedDuration} 秒），已丢弃`
    )
  }
  // 仅在明显码率异常且时长与标称不符时拦截，避免误伤合法低码率语音/声音作品。
  const bitrate = (bytes.byteLength * 8) / actual
  if (bitrate < 48_000 && expectedDuration - actual > 8) {
    throw new Error('音频码率异常，疑似试听片段或错误文件，已丢弃')
  }
}
