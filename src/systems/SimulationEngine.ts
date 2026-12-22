// Motor de simulação headless: orquestra os 4 pilares, o streaming de chunks e o save.
// Não depende de engine gráfica, de FPS nem da câmera do jogador.

import { EventBus, type EventBusOptions } from '../core/EventBus.js';
import { CHUNK_GRID, DISTRICTS } from '../config/portoErebo.js';
import { ChunkManager, type ChunkStreamer } from '../world/ChunkManager.js';
import type { SaveManager } from '../world/SaveManager.js';
import type { WorldState } from '../world/schema.js';
import { createCityLayout, type CityLayout } from '../config/cityLayout.js';
import { EconomySystem } from './EconomySystem.js';
import { FactionSystem } from './FactionSystem.js';
import { InfrastructureSystem } from './InfrastructureSystem.js';
import { PlayerSystem } from './PlayerSystem.js';
import { PoliticsSystem } from './PoliticsSystem.js';

export interface SimulationEngineOptions {
  state: WorldState;
  saveManager?: SaveManager;
  /** Salva automaticamente a cada N ticks (0 = desativado). */
  autosaveEveryTicks?: number;
  chunkStreamer?: ChunkStreamer;
  busOptions?: EventBusOptions;
  /** Layout urbano estático (opcional; derivado da config quando omitido). */
  layout?: CityLayout;
}

export class SimulationEngine {
  readonly state: WorldState;
  readonly bus: EventBus;
  readonly chunks: ChunkManager;
  readonly infrastructure: InfrastructureSystem;
  readonly economy: EconomySystem;
  readonly politics: PoliticsSystem;
  readonly factions: FactionSystem;
  readonly player: PlayerSystem;
  readonly layout: CityLayout;

  private readonly saveManager?: SaveManager;
  private readonly autosaveEveryTicks: number;

  constructor(options: SimulationEngineOptions) {
    this.state = options.state;
    this.saveManager = options.saveManager;
    this.autosaveEveryTicks = options.autosaveEveryTicks ?? 0;
    this.bus = new EventBus(options.busOptions);
    this.chunks = new ChunkManager(this.bus, CHUNK_GRID, options.chunkStreamer);
    for (const district of DISTRICTS) {
      this.chunks.registerChunk(district.id, district.chunk.cx, district.chunk.cy);
    }
    // Os quatro pilares assinam o mesmo barramento e trocam eventos entre si.
    this.infrastructure = new InfrastructureSystem(this.state, this.bus);
    this.economy = new EconomySystem(this.state, this.bus);
    this.politics = new PoliticsSystem(this.state, this.bus);
    this.factions = new FactionSystem(this.state, this.bus, (districtId) =>
      this.chunks.getLayerForDistrict(districtId),
    );
    this.layout = options.layout ?? createCityLayout();
    this.player = new PlayerSystem(this.state, this.bus, this.layout);
    // Carrega os chunks ao redor da posição persistida do jogador.
    this.chunks.updateViewer(this.state.player.x, this.state.player.y);
  }

  /** Avança a simulação em `count` ticks. */
  async tick(count = 1): Promise<void> {
    for (let step = 0; step < count; step += 1) {
      this.state.tick += 1;
      const tick = this.state.tick;
      this.bus.publish('world/tick', { tick });
      this.infrastructure.tick(tick);
      this.economy.tick(tick);
      this.politics.tick(tick);
      this.factions.tick(tick);
      this.player.tick(tick);
      if (this.saveManager && this.autosaveEveryTicks > 0 && tick % this.autosaveEveryTicks === 0) {
        await this.saveManager.save(this.state);
      }
    }
  }

  /** Salva o estado atual (se houver SaveManager configurado). */
  async save(): Promise<void> {
    if (!this.saveManager) throw new Error('SimulationEngine sem SaveManager configurado');
    await this.saveManager.save(this.state);
  }

  /** Move o jogador; o ChunkManager reage ao evento e aplica streaming/LOD. */
  async movePlayer(x: number, y: number): Promise<void> {
    const worldWidth = CHUNK_GRID.gridWidth * CHUNK_GRID.chunkSize;
    const worldHeight = CHUNK_GRID.gridHeight * CHUNK_GRID.chunkSize;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > worldWidth || y > worldHeight) {
      throw new Error(`Posição (${x}, ${y}) fora dos limites do mundo`);
    }
    this.state.player.x = x;
    this.state.player.y = y;
    this.bus.publish('player/moved', { x, y });
    await this.chunks.waitForIdle();
  }

  dispose(): void {
    this.chunks.dispose();
    this.bus.clear();
  }
}
