import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs';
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

/**
 * Served when no plugin is installed. The app always asks for `plugin/manifest.json`; without this
 * file the desktop shell's virtual host logs `net::ERR_FILE_NOT_FOUND` on every start.
 */
const EMPTY_PLUGIN_MANIFEST = '{"plugins":[]}\n';

/** Serves `<repo>/plugin/` at `/plugin/` in dev and copies installed plugins to `dist/plugin/` on build. */
function localPluginDir(): Plugin {
  const pluginDir = path.resolve(process.cwd(), 'plugin');
  return {
    name: 'visor-local-plugin-dir',
    configureServer(server) {
      server.middlewares.use('/plugin', (req, res, next) => {
        let cleanUrl: string;
        try {
          cleanUrl = decodeURIComponent((req.url ?? '').split(/[?#]/)[0]).replace(/^\/+/, '');
        } catch {
          return next();
        }
        if (!cleanUrl || cleanUrl.split(/[\\/]/).includes('..')) return next();
        const filePath = path.resolve(pluginDir, cleanUrl);
        const inside = filePath.startsWith(pluginDir + path.sep);
        if (inside && cleanUrl === 'manifest.json' && !existsSync(filePath)) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(EMPTY_PLUGIN_MANIFEST);
          return;
        }
        if (!inside || !existsSync(filePath) || !statSync(filePath).isFile()) {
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
      const outDir = path.resolve(process.cwd(), 'dist', 'plugin');
      copyPluginDir(pluginDir, outDir);
      const manifest = path.join(outDir, 'manifest.json');
      if (!existsSync(manifest)) {
        mkdirSync(outDir, { recursive: true });
        writeFileSync(manifest, EMPTY_PLUGIN_MANIFEST);
      }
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
