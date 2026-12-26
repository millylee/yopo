import { fileURLToPath } from 'node:url'
import { defineConfig } from 'wxt'

const icons = Object.fromEntries([16, 32, 48, 128].map(size => [size, `icons/${size}.png`]))
// WXT 0.21 still installs unimport's Vite transform with imports:false.
// Explicitly exclude our code so property names such as "storage" never
// inject a dependency on wxt/utils/storage into bookmark-core.
const explicitImports = { imports: [], exclude: [/.*/] }

export default defineConfig({
  srcDir: 'src',
  imports: explicitImports,
  modules: ['@wxt-dev/module-react'],
  manifest: ({ browser, manifestVersion }) => ({
    name: 'Yopo · 书签空间',
    description: '切换原生书签栏中的工作与家庭空间，连接 Yopo 本地导航服务。',
    permissions: ['bookmarks', 'storage', 'unlimitedStorage', 'alarms', 'nativeMessaging'],
    icons,
    ...(browser === 'firefox' ? {
      browser_specific_settings: {
        gecko: {
          id: 'yopo@local.yopo.app',
          strict_min_version: '140.0',
          data_collection_permissions: { required: ['bookmarksInfo'] },
        },
      },
    } : { minimum_chrome_version: '134' }),
    [manifestVersion === 2 ? 'browser_action' : 'action']: { default_title: 'Yopo 书签空间' },
  }),
  // Only legacy Chromium needs callback-to-Promise translation.
  vite: ({ manifestVersion, browser }) => ({
    resolve: { alias: manifestVersion === 2 && browser === 'chrome'
      ? [{ find: 'wxt/browser', replacement: '@wxt-dev/webextension-polyfill/browser' }] : [] },
    build: { target: browser === 'firefox' ? 'firefox140' : 'chrome134' },
  }),
  hooks: {
    'build:publicAssets'(_wxt, files) {
      const add = (name: string, source: string) => files.push({
        relativeDest: 'icons/' + name,
        absoluteSrc: fileURLToPath(new URL('../../assets/brand/' + source, import.meta.url)),
      })
      for (const size of Object.keys(icons)) add(size + '.png', `yopo-pip-${size}.png`)
      add('yopo.svg', 'yopo-round-light.svg')
      add('yopo-dark.svg', 'yopo-round-dark.svg')
    },
  },
})
