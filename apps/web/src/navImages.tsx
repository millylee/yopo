import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { NavImageRequest } from '@yopo/protocol'
import { client } from './useLibrary'
import { t } from './i18n'

// Requests are scoped by node, role and content version. Keep pixels only for
// mounted, nearby cards. No database-wide image cache or third-party requests.
type Pending = { image: NavImageRequest; receive: (src: string) => void }
const pending = new Map<Element, Pending>()
let loading = false
async function flush() {
  if (loading) return
  loading = true
  try {
    while (pending.size) {
      const batch = [...pending].slice(0, 8)
      for (const [el] of batch) pending.delete(el)
      try {
        const unique = new Map(batch.map(([, { image }]) => [JSON.stringify(image), image]))
        const { images } = await client.navigationImages([...unique.values()])
        for (const [, { image, receive }] of batch) {
          const match = images.find(i => i.id === image.id && i.kind === image.kind && i.key === image.key)
          if (match) receive(match.data)
        }
      } catch {
        // A missing or stale thumbnail leaves the local monogram intact.
      }
    }
  } finally {
    loading = false
  }
}

export function LocalImage({ id, kind, version, children }: {
  id: string; kind: NavImageRequest['kind']; version?: string; children: ReactNode
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [image, setImage] = useState<{ key: string; data: string }>()
  useEffect(() => {
    const el = ref.current
    if (!el || !version) return
    let visible = false
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      if (visible) {
        pending.set(el, {
          image: { id, kind, key: version },
          receive(data) { if (visible) setImage({ key: version, data }) },
        })
        requestAnimationFrame(flush)
      } else {
        pending.delete(el)
        setImage(undefined)
      }
    }, { rootMargin: '240px' })
    observer.observe(el)
    return () => {
      visible = false
      observer.disconnect()
      pending.delete(el)
    }
  }, [id, kind, version])
  return <span ref={ref} className={kind === 'icon' ? 'favicon' : 'preview'} aria-hidden="true">
    {image && image.key === version ? <img alt="" src={image.data} /> : children}
  </span>
}

export async function thumbnail(file: File, kind: NavImageRequest['kind']) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 4 * 1024 * 1024) {
    throw new Error(t("请选择不超过 4 MB 的 PNG、JPEG 或 WebP 图片。"))
  }
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error(t("无法读取图片。")) })
  try {
    const { width, height } = bitmap
    if (Math.max(width, height) > 4096 || width * height > 12_000_000) {
      throw new Error(t("图片最长边不能超过 4096 像素，总像素不能超过 1200 万。"))
    }
    const scale = Math.min(1, (kind === 'icon' ? 96 : 640) / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error(t("无法读取图片。"))
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png')
  } finally {
    bitmap.close()
  }
}
