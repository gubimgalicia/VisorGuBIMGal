import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';

const isDesktop = process.env.GUBIM_DESKTOP === '1';

function copyPluginDir(srcDir: string, destDir: string): void {
  if (!existsSync(srcDir)) return;
  for (const entry of readdirSync(srcDir)) {
    if (entry === '.gitkeep') continue;
    const from = path.join(srcDir, entry);
    const to = path.join(destDir, entry);
    const st = statSync(from);
    if (st.isDirectory()) {
      copyPluginDir(from, to);
    } else {
      mkdirSync(destDir, { recursive: true });
      copyFileSync(from, to);
    }
  }
}

/** Serves `<repo>/plugin/` at `/plugin/` in dev and copies installed plugins to `dist/plugin/` on build. */
function localPluginDir(): Plugin {
  const pluginDir = path.resolve(process.cwd(), 'plugin');
  return {
    name: 'visor-local-plugin-dir',
    configureServer(server) {
      server.middlewares.use('/plugin', (req, res, next) => {
        const cleanUrl = (req.url ?? '').split('?')[0].replace(/^\/+/, '');
        if (!cleanUrl || cleanUrl.includes('..')) return next();
        const filePath = path.resolve(pluginDir, cleanUrl);
        if (!filePath.startsWith(pluginDir) || !existsSync(filePath) || !statSync(filePath).isFile()) {
          return next();
        }
        const ext = path.extname(filePath).toLowerCase();
        const mime =
          ext === '.mjs' || ext === '.js'
            ? 'application/javascript; charset=utf-8'
            : ext === '.json'
              ? 'application/json; charset=utf-8'
              : 'application/octet-stream';
        res.setHeader('Content-Type', mime);
        res.end(readFileSync(filePath));
      });
    },
    closeBundle() {
      copyPluginDir(pluginDir, path.resolve(process.cwd(), 'dist', 'plugin'));
    },
  };
}

export default defineConfig({
  base: isDesktop ? './' : process.env.NODE_ENV === 'production' ? '/VisorGuBIMGal/' : '/',
  plugins: [solid(), localPluginDir()],
  server: {
    watch: {
      ignored: ['**/target/**', '**/handoff/**', '**/desktop/target/**'],
    },
  },
  worker: {
    format: 'es',
  },
});
