import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const ADMISSIONS = process.env.ADMISSIONS_URL || 'http://127.0.0.1:4001';
const ALLOCATION = process.env.ALLOCATION_URL || 'http://127.0.0.1:4002';
const SCORING = process.env.SCORING_URL || 'http://127.0.0.1:4003';
const RESULTS = process.env.RESULTS_URL || 'http://127.0.0.1:4004';
const SIMULATORS = process.env.SIMULATORS_URL || 'http://127.0.0.1:4005';

export default defineConfig({
  plugins: [react()],
  server: {
    port: Number(process.env.WEB_PORT || 5173),
    proxy: {
      '/api/demo': {
        target: SIMULATORS,
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/api\/demo/, '/internal/demo'),
      },
      '/api/auth': { target: ADMISSIONS, changeOrigin: true },
      '/api/profile': { target: ADMISSIONS, changeOrigin: true },
      '/api/exams': { target: ADMISSIONS, changeOrigin: true },
      '/api/applications': { target: ADMISSIONS, changeOrigin: true },
      '/api/payments': { target: ADMISSIONS, changeOrigin: true },
      '/api/objections': { target: ADMISSIONS, changeOrigin: true },
      '/api/internal/ledger': { target: ADMISSIONS, changeOrigin: true },
      '/api/allocation': { target: ALLOCATION, changeOrigin: true },
      '/api/cards': { target: ALLOCATION, changeOrigin: true },
      '/api/public/verify': { target: ALLOCATION, changeOrigin: true },
      '/api/scans': { target: SCORING, changeOrigin: true },
      '/api/reviews': { target: SCORING, changeOrigin: true },
      '/api/attendance': { target: SCORING, changeOrigin: true },
      '/api/keys': { target: SCORING, changeOrigin: true },
      '/api/scoring': { target: SCORING, changeOrigin: true },
      '/api/publication': { target: SCORING, changeOrigin: true },
      '/api/notifications': { target: SCORING, changeOrigin: true },
      '/api/departments': { target: SCORING, changeOrigin: true },
      '/api/results': { target: RESULTS, changeOrigin: true },
      '/api/public/selection': { target: RESULTS, changeOrigin: true },
    },
  },
});
