// Layout urbano determinístico de Porto Érebo (dados estáticos derivados da seed e da configuração).
// É usado pelo servidor (colisão e pontos de interação) e pelo cliente (renderização).
// Nada aqui é estado da simulação: o estado dinâmico vive no WorldState.

import { createRng } from '../core/random.js';
import type { DistrictId, FacilityId, ServiceType } from '../core/events.js';
import { CHUNK_GRID, DEFAULT_SEED, DISTRICTS } from './portoErebo.js';

export const BLOCK_SIZE = 64;
export const ROAD_WIDTH = 14;
export const BLOCKS_PER_SIDE = (CHUNK_GRID.gridWidth * CHUNK_GRID.chunkSize) / BLOCK_SIZE;
export const INTERACT_RANGE = 10;
export const PLAYER_RADIUS = 2.2;

export type PoiType = 'job' | 'market' | 'hospital' | 'faction' | 'facility';
export type ChunkTheme = 'downtown' | 'harbor' | 'industrial' | 'outskirts';
export type BlockKind = 'buildings' | 'park' | 'plaza' | 'reserved';

export interface CityBuilding {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  floors: number;
  theme: ChunkTheme;
  tint: number;
}

export interface CityBlock {
  bx: number;
  by: number;
  /** Centro do quarteirão. */
  x: number;
  y: number;
  theme: ChunkTheme;
  districtId: DistrictId | null;
  kind: BlockKind;
}

export interface CityPark {
  x: number;
  y: number;
  size: number;
  theme: ChunkTheme;
}

export interface CityPoi {
  id: string;
  type: PoiType;
  districtId: DistrictId;
  name: string;
  x: number;
  y: number;
  facilityId?: FacilityId;
  facilityType?: ServiceType;
}

export interface CityLayout {
  seed: number;
  worldWidth: number;
  worldHeight: number;
  blockSize: number;
  roadWidth: number;
  blocksPerSide: number;
  /** Tema por chunk; índice = cy * gridWidth + cx. */
  themeByChunk: ChunkTheme[];
  blocks: CityBlock[];
  buildings: CityBuilding[];
  parks: CityPark[];
  pois: CityPoi[];
  districtHubs: Record<DistrictId, { x: number; y: number }>;
}

/** O mar fica a oeste/sudoeste; a linha costeira avança com y. */
export function coastX(y: number): number {
  return 150 + 0.35 * Math.max(0, y - 500);
}

export function isWater(x: number, y: number): boolean {
  return y > 470 && x < coastX(y);
}

function chunkThemeAt(cx: number, cy: number): ChunkTheme {
  const px = (cx + 0.5) * CHUNK_GRID.chunkSize;
  const py = (cy + 0.5) * CHUNK_GRID.chunkSize;
  let best: ChunkTheme = 'outskirts';
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const district of DISTRICTS) {
    const dx = (district.chunk.cx + 0.5) * CHUNK_GRID.chunkSize - px;
    const dy = (district.chunk.cy + 0.5) * CHUNK_GRID.chunkSize - py;
    const distance = Math.hypot(dx, dy);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = district.id as ChunkTheme;
    }
  }
  return bestDistance <= CHUNK_GRID.chunkSize * 2.2 ? best : 'outskirts';
}

/** Distrito mais próximo de um ponto (usado para contexto de jogo e HUD). */
export function districtAt(layout: CityLayout, x: number, y: number): DistrictId {
  let best: DistrictId = DISTRICTS[0].id;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const district of DISTRICTS) {
    const hub = layout.districtHubs[district.id];
    const distance = Math.hypot(hub.x - x, hub.y - y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = district.id;
    }
  }
  return best;
}

export function findNearestPoi(layout: CityLayout, x: number, y: number, range = INTERACT_RANGE): CityPoi | null {
  let best: CityPoi | null = null;
  let bestDistance = range;
  for (const poi of layout.pois) {
    const distance = Math.hypot(poi.x - x, poi.y - y);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = poi;
    }
  }
  return best;
}

/** Colisão do jogador (círculo) com prédios, mar e limites do mundo. */
export function isBlocked(layout: CityLayout, x: number, y: number): boolean {
  if (x < 2 || y < 2 || x > layout.worldWidth - 2 || y > layout.worldHeight - 2) return true;
  if (isWater(x, y)) return true;
  for (const building of layout.buildings) {
    const left = building.x - PLAYER_RADIUS;
    const top = building.y - PLAYER_RADIUS;
    const right = building.x + building.w + PLAYER_RADIUS;
    const bottom = building.y + building.h + PLAYER_RADIUS;
    // Fora da caixa expandida: não colide.
    if (x < left || x > right || y < top || y > bottom) continue;
    // Mais próximo do que o raio em ambos os eixos: colisão real com o canto arredondado.
    const nearestX = Math.max(building.x, Math.min(x, building.x + building.w));
    const nearestY = Math.max(building.y, Math.min(y, building.y + building.h));
    const distance = Math.hypot(x - nearestX, y - nearestY);
    if (distance < PLAYER_RADIUS) return true;
  }
  return false;
}

/** Posição livre mais próxima (usada para destravar o jogador se um save cair dentro de um prédio). */
export function nearestFreePoint(layout: CityLayout, x: number, y: number): { x: number; y: number } {
  if (!isBlocked(layout, x, y)) return { x, y };
  for (let radius = 2; radius <= 80; radius += 2) {
    for (let angle = 0; angle < Math.PI * 2; angle += Math.PI / 8) {
      const candidateX = Math.min(layout.worldWidth - 3, Math.max(3, x + Math.cos(angle) * radius));
      const candidateY = Math.min(layout.worldHeight - 3, Math.max(3, y + Math.sin(angle) * radius));
      if (!isBlocked(layout, candidateX, candidateY)) return { x: candidateX, y: candidateY };
    }
  }
  return { x, y };
}

export function createCityLayout(seed: number = DEFAULT_SEED): CityLayout {
  const worldWidth = CHUNK_GRID.gridWidth * CHUNK_GRID.chunkSize;
  const worldHeight = CHUNK_GRID.gridHeight * CHUNK_GRID.chunkSize;
  const halfRoad = ROAD_WIDTH / 2;

  const themeByChunk: ChunkTheme[] = [];
  for (let cy = 0; cy < CHUNK_GRID.gridHeight; cy += 1) {
    for (let cx = 0; cx < CHUNK_GRID.gridWidth; cx += 1) themeByChunk.push(chunkThemeAt(cx, cy));
  }

  // Blocos reservados (praças, pontos de interesse e instalações) por distrito.
  type Reserved = { kind: BlockKind; poi?: Omit<CityPoi, 'x' | 'y'> };
  const reserved = new Map<string, Reserved>();
  const districtHubs: Record<DistrictId, { x: number; y: number }> = {};
  const blockCenter = (bx: number, by: number): { x: number; y: number } => ({
    x: bx * BLOCK_SIZE + BLOCK_SIZE / 2,
    y: by * BLOCK_SIZE + BLOCK_SIZE / 2,
  });
  const keyOf = (bx: number, by: number): string => `${bx},${by}`;
  const setReserved = (bx: number, by: number, value: Reserved): void => {
    if (bx < 0 || by < 0 || bx >= BLOCKS_PER_SIDE || by >= BLOCKS_PER_SIDE) return;
    reserved.set(keyOf(bx, by), value);
  };

  const pois: CityPoi[] = [];
  for (const district of DISTRICTS) {
    const hx = district.chunk.cx * 2;
    const hy = district.chunk.cy * 2;
    const hub = blockCenter(hx, hy);
    districtHubs[district.id] = hub;
    setReserved(hx, hy, { kind: 'plaza' });

    const civil: Array<{ ox: number; oy: number; type: PoiType; name: string; id: string }> = [
      { ox: -1, oy: -1, type: 'job', name: `Agência de Empregos — ${district.name}`, id: `job-${district.id}` },
      { ox: 1, oy: -1, type: 'market', name: `Mercado de ${district.name}`, id: `market-${district.id}` },
      { ox: -1, oy: 1, type: 'hospital', name: `Hospital de ${district.name}`, id: `hospital-${district.id}` },
      { ox: 1, oy: 1, type: 'faction', name: `Quartel do Crime — ${district.name}`, id: `faction-${district.id}` },
    ];
    for (const item of civil) {
      const bx = hx + item.ox;
      const by = hy + item.oy;
      const center = blockCenter(bx, by);
      setReserved(bx, by, { kind: 'reserved', poi: { id: item.id, type: item.type, districtId: district.id, name: item.name } });
      pois.push({ id: item.id, type: item.type, districtId: district.id, name: item.name, x: center.x, y: center.y });
    }

    const facilityOffsets = [
      { ox: -1, oy: 0 },
      { ox: 1, oy: 0 },
      { ox: 0, oy: -1 },
      { ox: 0, oy: 1 },
    ];
    district.facilities.forEach((facility, index) => {
      const offset = facilityOffsets[index % facilityOffsets.length];
      const bx = hx + offset.ox;
      const by = hy + offset.oy;
      const center = blockCenter(bx, by);
      setReserved(bx, by, {
        kind: 'reserved',
        poi: {
          id: `facility-${facility.id}`,
          type: 'facility',
          districtId: district.id,
          name: facility.name,
          facilityId: facility.id,
          facilityType: facility.type,
        },
      });
      pois.push({
        id: `facility-${facility.id}`,
        type: 'facility',
        districtId: district.id,
        name: facility.name,
        x: center.x,
        y: center.y,
        facilityId: facility.id,
        facilityType: facility.type,
      });
    });
  }

  // Quarteirões, prédios e parques.
  const blocks: CityBlock[] = [];
  const buildings: CityBuilding[] = [];
  const parks: CityPark[] = [];
  let buildingId = 0;

  for (let by = 0; by < BLOCKS_PER_SIDE; by += 1) {
    for (let bx = 0; bx < BLOCKS_PER_SIDE; bx += 1) {
      const cx = Math.floor(bx / 2);
      const cy = Math.floor(by / 2);
      const theme = themeByChunk[cy * CHUNK_GRID.gridWidth + cx];
      const center = blockCenter(bx, by);
      const special = reserved.get(keyOf(bx, by));
      const water = isWater(center.x, center.y);
      let kind: BlockKind = special?.kind ?? 'buildings';
      let districtId: DistrictId | null = null;
      if (!water) {
        const nearest = districtAt({ districtHubs } as CityLayout, center.x, center.y);
        const hub = districtHubs[nearest];
        if (Math.hypot(hub.x - center.x, hub.y - center.y) < CHUNK_GRID.chunkSize * 3.5) districtId = nearest;
      }
      blocks.push({ bx, by, x: center.x, y: center.y, theme, districtId, kind });
      if (water) continue;

      const rng = createRng(seed, 'block', bx, by);
      // Área útil interna do quarteirão.
      const usableX = bx * BLOCK_SIZE + halfRoad + 3;
      const usableY = by * BLOCK_SIZE + halfRoad + 3;
      const usable = BLOCK_SIZE - ROAD_WIDTH - 6;
      const gap = 3;

      const floorsFor = (themeName: ChunkTheme, roll: number): number => {
        if (themeName === 'downtown') return 3 + Math.floor(roll * 7);
        if (themeName === 'harbor') return 1 + Math.floor(roll * 3);
        if (themeName === 'industrial') return 1 + Math.floor(roll * 2);
        return 1;
      };

      const addBuilding = (x: number, y: number, w: number, h: number): void => {
        buildings.push({
          id: buildingId,
          x,
          y,
          w,
          h,
          floors: floorsFor(theme, rng()),
          theme,
          tint: rng(),
        });
        buildingId += 1;
      };

      if (special) {
        // Praça central fica aberta; quarteirões de POI/instalação ganham duas alas de prédios
        // deixando uma via central livre até o ponto de interesse.
        if (special.kind === 'reserved') {
          addBuilding(usableX, usableY, usable, 15);
          addBuilding(usableX, usableY + usable - 15, usable, 15);
        }
        continue;
      }

      const parkChance = theme === 'outskirts' ? 0.4 : theme === 'industrial' ? 0.05 : 0.07;
      if (rng() < parkChance) {
        kind = 'park';
        blocks[blocks.length - 1].kind = 'park';
        parks.push({ x: center.x, y: center.y, size: BLOCK_SIZE - ROAD_WIDTH - 4, theme });
        continue;
      }

      const pattern = rng();
      if (theme !== 'outskirts' && pattern < 0.28) {
        addBuilding(usableX, usableY, usable, usable);
      } else if (pattern < 0.54) {
        const half = (usable - gap) / 2;
        addBuilding(usableX, usableY, half, usable);
        addBuilding(usableX + half + gap, usableY, half, usable);
      } else if (pattern < 0.8) {
        const half = (usable - gap) / 2;
        addBuilding(usableX, usableY, usable, half);
        addBuilding(usableX, usableY + half + gap, usable, half);
      } else {
        const half = (usable - gap) / 2;
        addBuilding(usableX, usableY, half, half);
        addBuilding(usableX + half + gap, usableY, half, half);
        addBuilding(usableX, usableY + half + gap, half, half);
        addBuilding(usableX + half + gap, usableY + half + gap, half, half);
      }
    }
  }

  return {
    seed,
    worldWidth,
    worldHeight,
    blockSize: BLOCK_SIZE,
    roadWidth: ROAD_WIDTH,
    blocksPerSide: BLOCKS_PER_SIDE,
    themeByChunk,
    blocks,
    buildings,
    parks,
    pois,
    districtHubs,
  };
}
