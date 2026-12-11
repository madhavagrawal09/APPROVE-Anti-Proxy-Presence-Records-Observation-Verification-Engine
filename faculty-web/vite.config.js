import { defineConfig } from 'vite';

export default defineConfig({
  server: { proxy: { '/api': process.env.APPROVE_DEV_API || 'http://127.0.0.1:8000' } },
});
