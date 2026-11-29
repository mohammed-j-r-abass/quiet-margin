import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({plugins:[react()],server:{host:'127.0.0.1',proxy:{'/api':'http://localhost:4317','/auth':'http://localhost:4317'}},build:{chunkSizeWarningLimit:1600}});
