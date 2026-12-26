import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const daemonPort = Number(process.env.YOPO_PORT || 17321)
if (!Number.isInteger(daemonPort) || daemonPort < 1 || daemonPort > 65535) {
  throw new Error('YOPO_PORT 应为本机 Daemon 的实际端口')
}
const target = 'http://127.0.0.1:' + daemonPort

export default defineConfig({
  root: resolve(import.meta.dirname, 'src'),
  publicDir: false,
  plugins: [react()],
  resolve: { dedupe: ['react', 'react-dom'] },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    cors: false,
    proxy: {
      // Do not proxy the /native endpoint or accept other origins as our own.
      '^/api/(state|command)$': {
        target, changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', (outgoing, incoming) => {
            if (incoming.headers.origin === 'http://127.0.0.1:5173' &&
                incoming.headers.host === '127.0.0.1:5173') {
              outgoing.setHeader('Origin', target)
            }
          })
        },
      },
      '^/brand/yopo-(round-(light|dark)|pip)\\.svg$': { target, changeOrigin: true },
    },
  },
  build: {
    outDir: resolve(import.meta.dirname, '.output'),
    emptyOutDir: true,
    cssCodeSplit: false,
    modulePreload: false,
    // src/server.rs embeds exactly three files. Nothing can be fetched from a CDN.
    rolldownOptions: {
      output: {
        entryFileNames: 'app.js',
        assetFileNames: 'styles[extname]',
        codeSplitting: false,
      },
    },
  },
})
