import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** In development, serves the bundles in ../out at /bundles/, and their list at /bundles/index.json. */
function bundles(): Plugin {
  const root = resolve(__dirname, '../out');
  const types: Record<string, string> = {
    '.json': 'application/json',
    '.glb': 'model/gltf-binary',
    '.step': 'application/step',
    '.svg': 'image/svg+xml',
  };
  return {
    name: 'provebench-bundles',
    configureServer(server) {
      server.middlewares.use('/bundles', (req, res, next) => {
        const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
        if (url === '/index.json' || url === '/') {
          const names = existsSync(root)
            ? readdirSync(root).filter((d) => existsSync(join(root, d, 'scene.json')) || existsSync(join(root, d, 'live.json')))
            : [];
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(names));
          return;
        }
        const file = resolve(root, '.' + url);
        if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');
        createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig(({ mode }) =>
  mode === 'lib'
    ? {
        build: {
          lib: { entry: 'src/index.ts', formats: ['es'], fileName: () => 'provebench-viewer.js' },
          rollupOptions: { external: ['three', /^three\//], output: { assetFileNames: 'provebench-viewer.[ext]' } },
        },
      }
    : { plugins: [bundles()], server: { port: 5180 }, build: { target: 'es2022' } },
);
