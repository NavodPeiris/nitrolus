import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** The client on 5174; `/tutor` goes to the Mastra server (`mastra dev`, 4174). */
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    strictPort: true,
    proxy: { '/tutor': 'http://localhost:4174' },
  },
});
