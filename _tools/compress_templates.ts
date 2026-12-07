// compress_templates.ts - shrink templates/*.glb in place: dedup +
// quantize (skin-safe per gltf-transform docs) + prune. Same recipe as
// compress_atlas.ts, aimed at the baked body templates.
//   bun _tools/compress_templates.ts
import { createRequire } from 'node:module';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const clientRequire = createRequire(join(import.meta.dir, '..', 'client', 'package.json'));
const { NodeIO } = clientRequire('@gltf-transform/core') as typeof import('@gltf-transform/core');
const { ALL_EXTENSIONS } = clientRequire('@gltf-transform/extensions') as typeof import('@gltf-transform/extensions');
const { dedup, prune, quantize, meshopt, weld } = clientRequire('@gltf-transform/functions') as typeof import('@gltf-transform/functions');
const { MeshoptDecoder, MeshoptEncoder } = clientRequire('meshoptimizer') as typeof import('meshoptimizer');

const DIR = join(import.meta.dir, '..', 'client', 'public', 'assets', 'models', 'templates');
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

for (const f of readdirSync(DIR).filter((n) => n.endsWith('.glb'))) {
  const p = join(DIR, f);
  const before = statSync(p).size;
  const doc = await io.read(p);
  await doc.transform(
    weld(),
    dedup(),
    quantize({
      quantizePosition: 14,
      quantizeNormal: 10,
      quantizeColor: 8,
      quantizeGeneric: 8,
      quantizeWeight: 8,
      quantizeTexcoord: 8,
    }),
    prune(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  await io.write(p, doc);
  const after = statSync(p).size;
  console.log(`${f}: ${(before / 1e6).toFixed(1)}MB -> ${(after / 1e3).toFixed(0)}KB`);
}
