/** Program pinning. Three.js releases a shader program when the last
 *  material using it is disposed - so every warm instance that gets
 *  disposed (beam, ribbons, explosions, bake rigs) UNDOES the warm, and
 *  the first live use pays the compile again (progdiff: big compile
 *  hitches yet zero net new programs = compile-release churn). Pinning
 *  neuters material.dispose on the warm instances: the program refcount
 *  never reaches zero, live transients can churn freely. Memory cost is
 *  a few dozen materials; render cost zero (all 500m underground). */
const pinned = new Set<unknown>();
const pinnedVariantKeys = new Set<string>();
const pinnedPrograms = new WeakSet<object>();

/** Exact program retention. Material-level pinning is necessarily
 *  approximate because carrier shape, render target, and light context all
 *  subdivide the real program key after the material exists. A compiled
 *  shader variant is session-finite in this game, while a first-use compile
 *  is a frame-breaking stall, so each program gets one immortal refcount
 *  the first time it is observed. Disposals may release every material
 *  reference; the program itself never round-trips back to zero. */
export function pinPrograms(programs: readonly unknown[] | undefined): void {
  if (!programs) {return;}
  for (const p of programs) {
    if ((typeof p !== 'object' && typeof p !== 'function') || p === null || pinnedPrograms.has(p)) {continue;}
    pinnedPrograms.add(p);
    const rec = p as { usedTimes?: unknown };
    if (typeof rec.usedTimes === 'number') {rec.usedTimes += 1;}
  }
}

/** Permanent field census: whether post-pin shader mutation actually
 *  happens in live matches, or a regression reopens the lazy-compile path. */
export const pinStats = { variants: 0, mutations: 0, carriers: 0 };

/** One immortal specimen per shader-variant key, not per material instance.
 *  The program-release guarantee only needs a single living material per
 *  distinct program; neutering EVERY material the sweep caught (the old
 *  design) made all mid-match churn immortal - measured end-to-end as
 *  GPU textures climbing +5/min through entire matches (67->131 in 12min)
 *  while programs stayed flat. Key is generous on purpose: over-pinning
 *  costs one specimen per spurious split, under-pinning only re-admits
 *  partial churn. customProgramCacheKey carries the onBeforeCompile
 *  variants (hull rims, bake rigs) that constructor+maps cannot see. */
function materialShapeKey(mat: Record<string, unknown>): string {
  let k = `${mat.type}|${(mat.name as string) ?? ''}`;
  const vs = mat.vertexShader as string | undefined;
  if (vs) {k += `|v${vs.length}f${((mat.fragmentShader as string) ?? '').length}`;}
  const defs = mat.defines as Record<string, unknown> | undefined;
  if (defs) {k += `|d${Object.keys(defs).toSorted().join(',')}`;}
  for (const slot of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'lightMap', 'bumpMap', 'displacementMap']) {
    if (mat[slot]) {k += `|${slot}`;}
  }
  // Program keys carry material render-state dimensions too. Omitting
  // transparency/side/fog under-keyed one specimen across variants whose
  // compiled shaders genuinely differ (transparent combat flashes versus
  // opaque bodies are the recurring case).
  return `${k}|tr${mat.transparent === true ? 1 : 0}sd${String(mat.side ?? 0)}fg${mat.fog === true ? 1 : 0}vc${mat.vertexColors === true ? 1 : 0}at${(mat.alphaTest as number) > 0 ? 1 : 0}ah${mat.alphaHash === true ? 1 : 0}`;
}

type CarrierShape = {
  isSkinnedMesh?: boolean;
  isInstancedMesh?: boolean;
  instanceColor?: unknown;
  morphTargetInfluences?: unknown;
  geometry?: { attributes?: Record<string, { itemSize?: number } | undefined>; morphAttributes?: Record<string, unknown> };
} | undefined;

function bit(value: unknown): number {
  return value ? 1 : 0;
}

function carrierParts(c: CarrierShape): {
  carrier: NonNullable<CarrierShape>;
  attrs: Record<string, { itemSize?: number } | undefined>;
  morphs: Record<string, unknown>;
} {
  const carrier = c ?? {};
  const geometry = carrier.geometry ?? {};
  return { carrier, attrs: geometry.attributes ?? {}, morphs: geometry.morphAttributes ?? {} };
}

function vertexColorSize(color: { itemSize?: number } | undefined): number {
  if (!color) {return 0;}
  return color.itemSize ?? 3;
}

function carrierShapeKey(c: CarrierShape): string {
  // Programs also split on mesh use-flags - the same material compiles a
  // different variant on a skinned/morph carrier than on a static mesh,
  // and again on instanced/instance-color carriers (debris and swarm lanes).
  const { carrier, attrs, morphs } = carrierParts(c);
  const instanced = bit(carrier.isInstancedMesh === true);
  return `|sk${bit(carrier.isSkinnedMesh === true)}`
    + `|mo${bit(carrier.morphTargetInfluences !== undefined)}`
    + `|in${instanced}`
    + `|ic${instanced * bit(carrier.instanceColor != null)}`
    + `|nn${bit(attrs.normal == null)}`
    + `|gc${vertexColorSize(attrs.color)}`
    + `|nu${bit(attrs.uv == null)}`
    + `|mc${bit(morphs.color != null)}`
    + `|mn${bit(morphs.normal != null)}`;
}

function customCacheKey(mat: Record<string, unknown>): string {
  try {
    const ck = (mat as { customProgramCacheKey?: () => string }).customProgramCacheKey?.();
    return ck ? `|c${ck.length}${ck.slice(0, 40)}` : '';
  } catch { return ''; } // cache key best-effort
}

function pinVariantKey(mat: Record<string, unknown>, carrier?: unknown): string {
  return materialShapeKey(mat) + carrierShapeKey(carrier as CarrierShape) + customCacheKey(mat);
}

function materialList(material: unknown): unknown[] {
  if (Array.isArray(material)) {return material;}
  return material ? [material] : [];
}

export function pinMaterials(root: { traverse(cb: (o: never) => void): void }, carriers?: object[]): void {
  root.traverse((o: never): void => {
    const obj = o as { material?: unknown };
    const mats = materialList(obj.material);
    let fresh = false;
    for (const m of mats) {
      const mat = m as { dispose(): void };
      const wasPinned = pinned.has(mat);
      const key = pinVariantKey(mat as unknown as Record<string, unknown>, obj);
      if (pinnedVariantKeys.has(key)) {continue;} // variant already immortal - this instance stays mortal
      pinnedVariantKeys.add(key);
      pinStats.variants += 1;
      if (wasPinned) {pinStats.mutations += 1;}
      // Disposal only needs neutering once, but the variant check must run
      // even on an already-pinned material: team/rim/bake patches mutate
      // customProgramCacheKey AFTER the first sweep, and skipping here meant
      // the mutated shader compiled lazily on its first live draw.
      if (!pinned.has(mat)) {
        pinned.add(mat);
        mat.dispose = (): void => undefined;
      }
      fresh = true;
    }
    // Carriers of never-before-seen variants - the mid-match straggler
    // precompile keys off these. Repeat reports for one material are
    // deliberate when post-spawn patches mutate its shader key.
    if (fresh && carriers) {carriers.push(obj as object); pinStats.carriers += 1;}
  });
}
