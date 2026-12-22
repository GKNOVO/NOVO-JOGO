// Gerador pseudoaleatório determinístico.
// O estado do RNG não é persistido: cada rolagem deriva de (seed do mundo + partes).
// Assim, carregar um save e continuar a simulação produz o mesmo resultado.

/** Hash FNV-1a de 32 bits sobre a lista de partes. */
export function hashSeed(...parts: Array<string | number>): number {
  let hash = 2166136261 >>> 0;
  for (const part of parts) {
    const text = String(part);
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    hash ^= 0x9e3779b9;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

/** Cria um gerador mulberry32 determinístico a partir da seed e das partes. */
export function createRng(seed: number, ...parts: Array<string | number>): () => number {
  let state = hashSeed(seed, ...parts);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
