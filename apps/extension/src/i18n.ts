import { browser } from 'wxt/browser'

export const locales = ['zh-CN', 'zh-TW', 'en'] as const
export type Locale = (typeof locales)[number]
export function asLocale(value: unknown): Locale {
  return value === 'zh-TW' || value === 'en' ? value : 'zh-CN'
}
let locale: Locale = 'zh-CN'

export function currentLocale(): Locale {
  return locale
}

export function t(zh: string, tw: string, en: string): string {
  return locale === 'en' ? en : locale === 'zh-TW' ? tw : zh
}

// Keep this preference scoped to one browser profile, independent of the
// Web app, and never translate folder names or other user-authored content.
export async function initializeLocale(): Promise<void> {
  const saved = await browser.storage.local.get('locale')
  locale = asLocale(saved.locale)
  if (typeof document !== 'undefined') document.documentElement.lang = locale
}
