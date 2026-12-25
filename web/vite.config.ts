import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  base: './',
  plugins: [react()],
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@zama-fhe/sdk', '@fhevm/sdk'] },
  server: { headers },
  preview: { headers },
});
