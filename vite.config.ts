import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

const isDesktop = process.env.GUBIM_DESKTOP === '1';

export default defineConfig({
  base: isDesktop ? './' : process.env.NODE_ENV === 'production' ? '/VisorGuBIMGal/' : '/',
  plugins: [solid()],
  server: {
    watch: {
      ignored: ['**/target/**', '**/handoff/**', '**/desktop/target/**'],
    },
  },
  worker: {
    format: 'es',
  },
});
