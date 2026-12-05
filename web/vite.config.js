import { defineConfig } from 'vite'

const apiTarget = process.env.API_URL || 'http://127.0.0.1:8088'

const proxy = {
  '/api': {
    target: apiTarget,
    changeOrigin: true,
    rewrite: path => path.replace(/^\/api/, ''),
  },
}

export default defineConfig({
  server: { proxy },
  preview: { proxy },
})
