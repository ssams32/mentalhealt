import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from "vite-plugin-singlefile";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default defineConfig(({ mode }) => {
  return {
    base: './',
    server: {
      port: 8888,
      host: true,
      proxy: {
        '/api': {
          target: 'http://localhost:8889',
          changeOrigin: true,
          secure: false,
        },
        '/attachments': {
          target: 'http://localhost:8889',
          changeOrigin: true,
          secure: false,
        },
        '/ocro': {
          target: 'http://localhost:8889',
          changeOrigin: true,
          secure: false,
        }
      }
    },
    build: {
      outDir: 'dist',
      assetsDir: 'assets',
      emptyOutDir: true,
    },
    plugins: [
      react(),
      // viteSingleFile({ useRecommendedBuildConfig: true })
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      }
    },
    optimizeDeps: {
      exclude: [
        'tesseract.js',
      ],
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'lucide-react',
        'recharts',
        'lodash',
      ],
    },
  };
});
