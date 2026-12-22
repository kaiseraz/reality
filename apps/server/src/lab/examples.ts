import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createGunzip } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LabExample } from '@reality/schemas';
import { mediaTypeOf } from '../artifacts/file-store.ts';

/**
 * The lab page's examples: finished provebench bundles shipped in <repo>/samples/lab, each file
 * gzipped (samples/pack-lab.mjs writes them and their index). The same for everyone.
 */
export function registerLabExampleRoutes(app: FastifyInstance, samplesDir: string) {
  const dir = join(samplesDir, 'lab');
  let index: Promise<LabExample[]> | undefined;
  /** Read once. A samples folder without examples simply has none. */
  const examples = () =>
    (index ??= readFile(join(dir, 'index.json'), 'utf8').then(
      (text) => JSON.parse(text) as LabExample[],
      (e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return [];
        index = undefined;
        throw e;
      },
    ));

  app.get('/api/lab/examples', async () => examples());

  app.get('/api/lab/examples/:id/:name', async (req, reply) => {
    const { id, name } = z.object({ id: z.string(), name: z.string() }).parse(req.params);
    const { download } = z.object({ download: z.string().optional() }).parse(req.query);
    // Only what the index names is served, so a path can never leave the folder.
    const file = (await examples()).find((e) => e.id === id)?.files.find((f) => f.name === name);
    if (!file) return reply.code(404).send({ error: 'not_found' });
    const type = mediaTypeOf(name);
    // A drawing or layer is a picture: never run, nothing loaded from it.
    if (type === 'image/svg+xml')
      reply.header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'");
    reply
      .header('content-type', type)
      .header('x-content-type-options', 'nosniff')
      .header('vary', 'accept-encoding')
      .header('cache-control', 'private, max-age=3600');
    if (download) reply.header('content-disposition', `attachment; filename="${name}"`);
    const packed = createReadStream(join(dir, id, `${name}.gz`));
    if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? '')))
      return reply.header('content-encoding', 'gzip').send(packed);
    const plain = createGunzip();
    packed.on('error', (e) => plain.destroy(e));
    return reply.send(packed.pipe(plain));
  });
}
