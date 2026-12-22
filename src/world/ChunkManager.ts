// Streaming espacial de Porto Érebo: chunks em grade, carregamento por proximidade e LOD de simulação.

import type { EventBus, Unsubscribe } from '../core/EventBus.js';
import type { ChunkKey, DistrictId, SimulationLayer } from '../core/events.js';
import type { ChunkGridView } from '../config/portoErebo.js';

export interface ChunkDefinition {
  key: ChunkKey;
  cx: number;
  cy: number;
  districtId: DistrictId;
}

export interface ChunkStreamer {
  load(definition: ChunkDefinition): void | Promise<void>;
  unload(definition: ChunkDefinition): void | Promise<void>;
}

export interface LoadedChunk {
  key: ChunkKey;
  cx: number;
  cy: number;
  districtId: DistrictId;
  layer: 'full' | 'statistical';
}

/**
 * Gerencia quais chunks estão carregados ao redor do jogador.
 * - Chunk dentro do raio "full": simulação detalhada (camada FULL).
 * - Chunk entre os raios "full" e "statistical": simulação agregada (camada STATISTICAL).
 * - Demais chunks: descarregados; o distrito usa a camada DORMANT (simulação estatística leve).
 */
export class ChunkManager {
  private readonly registry = new Map<ChunkKey, ChunkDefinition>();
  private readonly loaded = new Map<ChunkKey, 'full' | 'statistical'>();
  private readonly pending = new Set<Promise<void>>();
  private readonly unsubscribe: Unsubscribe;
  private viewerPosition: { x: number; y: number } | null = null;

  constructor(
    private readonly bus: EventBus,
    readonly grid: ChunkGridView,
    private readonly streamer?: ChunkStreamer,
  ) {
    this.unsubscribe = bus.subscribe('player/moved', ({ x, y }) => this.updateViewer(x, y));
  }

  keyOf(cx: number, cy: number): ChunkKey {
    return `${cx}:${cy}`;
  }

  worldToChunk(x: number, y: number): { cx: number; cy: number } {
    return { cx: Math.floor(x / this.grid.chunkSize), cy: Math.floor(y / this.grid.chunkSize) };
  }

  chunkCenter(cx: number, cy: number): { x: number; y: number } {
    return {
      x: (cx + 0.5) * this.grid.chunkSize,
      y: (cy + 0.5) * this.grid.chunkSize,
    };
  }

  /** Registra um chunk no mundo. Lança erro se as coordenadas estiverem fora da grade ou duplicadas. */
  registerChunk(districtId: DistrictId, cx: number, cy: number): ChunkDefinition {
    if (!Number.isInteger(cx) || !Number.isInteger(cy)) throw new Error(`Chunk inválido (${cx}, ${cy})`);
    if (cx < 0 || cy < 0 || cx >= this.grid.gridWidth || cy >= this.grid.gridHeight) {
      throw new Error(`Chunk (${cx}, ${cy}) fora da grade ${this.grid.gridWidth}x${this.grid.gridHeight}`);
    }
    const key = this.keyOf(cx, cy);
    if (this.registry.has(key)) throw new Error(`Chunk ${key} já registrado`);
    const definition: ChunkDefinition = { key, cx, cy, districtId };
    this.registry.set(key, definition);
    return definition;
  }

  /** Atualiza a posição de interesse (jogador) e aplica carga/descarga com LOD. */
  updateViewer(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Posição do viewer inválida');
    this.viewerPosition = { x, y };
    const origin = this.worldToChunk(x, y);
    const desired = new Map<ChunkKey, 'full' | 'statistical'>();

    for (const definition of this.registry.values()) {
      const distance = Math.hypot(definition.cx - origin.cx, definition.cy - origin.cy);
      if (distance <= this.grid.fullRadiusChunks) desired.set(definition.key, 'full');
      else if (distance <= this.grid.statisticalRadiusChunks) desired.set(definition.key, 'statistical');
    }

    // Descarrega chunks que saíram do raio.
    for (const key of [...this.loaded.keys()]) {
      if (desired.has(key)) continue;
      this.loaded.delete(key);
      const definition = this.registry.get(key)!;
      this.track(this.streamer?.unload(definition));
      this.bus.publish('chunk/deactivated', {
        chunkKey: key,
        cx: definition.cx,
        cy: definition.cy,
        districtId: definition.districtId,
      });
    }

    // Carrega chunks novos ou atualiza a camada dos existentes.
    for (const [key, layer] of desired) {
      const definition = this.registry.get(key)!;
      const previous = this.loaded.get(key);
      if (!previous) {
        this.loaded.set(key, layer);
        this.track(this.streamer?.load(definition));
        this.bus.publish('chunk/activated', {
          chunkKey: key,
          cx: definition.cx,
          cy: definition.cy,
          districtId: definition.districtId,
          layer,
        });
      } else if (previous !== layer) {
        this.loaded.set(key, layer);
        this.bus.publish('chunk/layer-changed', {
          chunkKey: key,
          cx: definition.cx,
          cy: definition.cy,
          districtId: definition.districtId,
          from: previous,
          to: layer,
        });
      }
    }
  }

  getViewerPosition(): { x: number; y: number } | null {
    return this.viewerPosition ? { ...this.viewerPosition } : null;
  }

  getLoadedChunks(): LoadedChunk[] {
    const result: LoadedChunk[] = [];
    for (const [key, layer] of this.loaded) {
      const definition = this.registry.get(key)!;
      result.push({ key, cx: definition.cx, cy: definition.cy, districtId: definition.districtId, layer });
    }
    return result;
  }

  getLayerOfChunk(key: ChunkKey): 'full' | 'statistical' | undefined {
    return this.loaded.get(key);
  }

  /** Camada de simulação de um distrito: FULL se algum chunk do distrito está em foco, senão STATISTICAL ou DORMANT. */
  getLayerForDistrict(districtId: DistrictId): SimulationLayer {
    let best: 'full' | 'statistical' | null = null;
    for (const [key, layer] of this.loaded) {
      if (this.registry.get(key)!.districtId !== districtId) continue;
      if (layer === 'full') return 'full';
      best = 'statistical';
    }
    return best ?? 'dormant';
  }

  getRegisteredChunks(): ChunkDefinition[] {
    return [...this.registry.values()];
  }

  getDistrictIds(): DistrictId[] {
    const ids = new Set<DistrictId>();
    for (const definition of this.registry.values()) ids.add(definition.districtId);
    return [...ids];
  }

  /** Aguarda carregadores/descarregadores assíncronos pendentes. */
  async waitForIdle(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending]);
    }
  }

  dispose(): void {
    this.unsubscribe();
    this.loaded.clear();
  }

  private track(result: void | Promise<void> | undefined): void {
    if (!result) return;
    const promise = Promise.resolve(result);
    this.pending.add(promise);
    void promise
      .catch(() => undefined)
      .finally(() => {
        this.pending.delete(promise);
      });
  }
}
