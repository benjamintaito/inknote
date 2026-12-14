import { createReadStream, readFileSync } from 'fs'
import { createRequire } from 'module'
import { dirname, join, resolve } from 'path'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const require = createRequire(import.meta.url)
const packageDir = (name: string) => dirname(require.resolve(`${name}/package.json`))

/**
 * Ship the OCR engine with the app instead of letting tesseract.js fetch it
 * from a CDN at runtime: the worker script, the LSTM WebAssembly cores (the
 * worker picks one depending on SIMD support) and the Spanish/English models.
 *
 * The files are served under /ocr/ by the dev server and emitted to
 * out/renderer/ocr/ by the build. See src/renderer/src/utils/ocr.ts.
 */
function ocrAssets(): Plugin {
  const tesseract = packageDir('tesseract.js')
  const core = packageDir('tesseract.js-core')
  const lang = (code: string) =>
    join(packageDir(`@tesseract.js-data/${code}`), '4.0.0_best_int', `${code}.traineddata.gz`)

  const files: Record<string, string> = {
    'ocr/worker.min.js': join(tesseract, 'dist', 'worker.min.js'),
    'ocr/core/tesseract-core-lstm.wasm.js': join(core, 'tesseract-core-lstm.wasm.js'),
    'ocr/core/tesseract-core-simd-lstm.wasm.js': join(core, 'tesseract-core-simd-lstm.wasm.js'),
    'ocr/core/tesseract-core-relaxedsimd-lstm.wasm.js': join(core, 'tesseract-core-relaxedsimd-lstm.wasm.js'),
    'ocr/lang/spa.traineddata.gz': lang('spa'),
    'ocr/lang/eng.traineddata.gz': lang('eng'),
  }

  return {
    name: 'inknote:ocr-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const key = (req.url ?? '').split('?')[0].replace(/^\//, '')
        const file = files[key]
        if (!file) return next()
        res.setHeader('Content-Type', key.endsWith('.js') ? 'text/javascript' : 'application/gzip')
        createReadStream(file).pipe(res)
      })
    },
    generateBundle() {
      for (const [fileName, path] of Object.entries(files)) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(path) })
      }
    },
  }
}

/**
 * The Vite dev server injects an inline script (React Fast Refresh preamble),
 * so development needs 'unsafe-inline' in script-src. Production keeps the
 * strict policy written in index.html.
 */
function devCsp(): Plugin {
  return {
    name: 'inknote:dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
    },
  }
}

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        output: {
          format: 'es'
        }
      }
    }
  },
  preload: {
    build: {
      rollupOptions: {
        output: {
          format: 'cjs'
        }
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react(), ocrAssets(), devCsp()],
    css: {
      postcss: './postcss.config.js'
    }
  }
})
