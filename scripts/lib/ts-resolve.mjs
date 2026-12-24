import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Lets Node load the app's TypeScript as Vite does: an extensionless relative import is a `.ts`
 * file, or a folder's `index.ts` (`../../shared/i18n`). Register it before importing app modules,
 * and import those dynamically: static imports are resolved before any code runs.
 */
export function registerTsResolve() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (err) {
        if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
          const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
          for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')]) {
            if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
          }
        }
        throw err;
      }
    }
  });
}
