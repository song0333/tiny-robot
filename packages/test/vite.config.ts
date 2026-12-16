import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import { vanillaThemePlugin } from '../components/scripts/vanilla-theme.mjs'

export default defineConfig({
  plugins: [vue(), vueJsx(), vanillaThemePlugin()],
  server: {
    port: 3333,
    host: true,
  },
  preview: {
    port: 3333,
    host: true,
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: true,
    target: 'esnext',
    rollupOptions: {
      input: {
        main: 'index.html',
        quickAssist: 'quick-assist/index.html',
        quickAssistActivationDemo: 'quick-assist/activation-demo.html',
        quickAssistBrowserBundles: 'quick-assist/browser-bundles.html',
        quickAssistMonacoManual: 'quick-assist/monaco-manual.html',
        quickAssistMonacoPlayground: 'quick-assist/monaco-playground.html',
        quickAssistSpikeEditors: 'quick-assist/spike-editors.html',
        quickAssistUmd: 'quick-assist/umd.html',
        vanillaTheme: 'vanilla-theme/index.html',
      },
    },
  },
})
