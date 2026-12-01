
import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig(({ mode }) => {
    return {
        root: '.',
        base: './',
        server: {
            port: 3000,
            host: '0.0.0.0',
            proxy: {
                '/api': {
                    target: 'http://localhost:3001',
                    changeOrigin: true,
                    secure: false,
                },
                '/attachments': {
                    target: 'http://localhost:3001',
                    changeOrigin: true,
                    secure: false,
                }
            }
        },
        build: {
            outDir: 'dist-local',
            assetsDir: 'assets',
            emptyOutDir: true,
            chunkSizeWarningLimit: 1000,
        },
        plugins: [
            react(),
            // viteSingleFile() // Removed for NAS build to prevent silent OOM crashes
        ],
        resolve: {
            alias: {
                '@': path.resolve(__dirname, '.'),
            }
        }
    };
});
