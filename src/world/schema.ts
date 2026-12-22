// Esquema persistente do mundo (WorldState) e validação de invariantes.

import type {
  DistrictId,
  FacilityId,
  FactionId,
  GovernmentForm,
  LawKind,
  ResourceKind,
  ServiceType,
} from '../core/events.js';
import {
  CHUNK_GRID,
  DISTRICTS,
  RESOURCE_KINDS,
  SERVICE_TYPES,
} from '../config/portoErebo.js';

export const SCHEMA_VERSION = 2;

export interface MarketState {
  stock: number;
  capacity: number;
  price: number;
  basePrice: number;
  shortage: boolean;
}

export interface DistrictEconomyState {
  markets: Record<ResourceKind, MarketState>;
}

export interface TradeRouteState {
  id: string;
  from: DistrictId;
  to: DistrictId;
  resource: ResourceKind;
  volumePerTick: number;
  active: boolean;
  disruption: 'war' | null;
}

export interface EconomyState {
  districts: Record<DistrictId, DistrictEconomyState>;
  routes: TradeRouteState[];
  inflation: number;
}

export interface FacilityState {
  id: FacilityId;
  districtId: DistrictId;
  type: ServiceType;
  name: string;
  condition: number;
  operational: boolean;
  destroyed: boolean;
  destroyedAtTick: number | null;
  degradedReported: boolean;
  capacity: number;
}

export interface DistrictInfrastructureState {
  services: Record<ServiceType, number>;
  outageActive: Record<ServiceType, boolean>;
}

export interface InfrastructureState {
  facilities: Record<FacilityId, FacilityState>;
  districts: Record<DistrictId, DistrictInfrastructureState>;
}

export interface LawState {
  id: string;
  kind: LawKind;
  districtId: DistrictId | 'all';
  enactedAtTick: number;
  active: boolean;
}

export interface GovernmentState {
  form: GovernmentForm;
  method: 'initial' | 'election' | 'coup';
  sinceTick: number;
}

export interface PoliticsState {
  taxRate: number;
  approval: Record<DistrictId, number>;
  budget: number;
  corruption: number;
  laws: LawState[];
  recentCrime: Record<DistrictId, number>;
  lastElectionTick: number;
  government: GovernmentState;
}

export interface FactionState {
  id: FactionId;
  name: string;
  leaderName: string;
  leaderAlive: boolean;
  treasury: number;
  influence: number;
  aggression: number;
  territory: Record<DistrictId, number>;
  relations: Record<FactionId, number>;
  atWarWith: FactionId[];
  defeated: boolean;
  defeatedAtTick: number | null;
}

export interface FactionSystemState {
  factions: Record<FactionId, FactionState>;
  districtSecurity: Record<DistrictId, number>;
}

export type WorldLogCategory = 'economy' | 'politics' | 'factions' | 'infrastructure' | 'player' | 'world';

export interface WorldLogEntry {
  id: string;
  tick: number;
  category: WorldLogCategory;
  type: string;
  description: string;
  data?: Record<string, string | number | boolean>;
}

export interface PlayerContract {
  id: string;
  kind: 'delivery' | 'sabotage';
  /** Quem paga o contrato: prefeitura (city) ou o id de uma facção. */
  issuer: 'city' | FactionId;
  /** Distrito de destino (entrega) ou do alvo (sabotagem). */
  districtId: DistrictId;
  facilityId: FacilityId | null;
  reward: number;
  acceptedAtTick: number;
  expiresAtTick: number;
}

export interface PlayerStats {
  shifts: number;
  robberies: number;
  contractsCompleted: number;
  bribesPaid: number;
  timesBusted: number;
  moneyEarned: number;
  moneySpent: number;
}

export interface PlayerState {
  x: number;
  y: number;
  /** Dinheiro em espécie. Todo ganho tem origem rastreável (verba pública ou caixa de facção). */
  money: number;
  /** Saúde de 0 a 100. */
  health: number;
  /** Nível de procurado de 0 a 5. */
  wanted: number;
  contract: PlayerContract | null;
  workReadyAtTick: number;
  robReadyAtTick: number;
  stats: PlayerStats;
}

/** Estado completo e persistente do mundo. Nada aqui pode ser reiniciado silenciosamente. */
export interface WorldState {
  schemaVersion: number;
  worldId: string;
  seed: number;
  tick: number;
  player: PlayerState;
  economy: EconomyState;
  infrastructure: InfrastructureState;
  politics: PoliticsState;
  factions: FactionSystemState;
  /** Histórico imutável: só cresce, nunca é reescrito ou truncado. */
  worldLog: WorldLogEntry[];
}

export interface WorldLogInput {
  category: WorldLogCategory;
  type: string;
  description: string;
  data?: Record<string, string | number | boolean>;
}

/** Anexa uma entrada ao histórico do mundo. Esta é a única forma de registrar história. */
export function recordWorldEvent(state: WorldState, input: WorldLogInput): WorldLogEntry {
  const entry: WorldLogEntry = {
    id: `log-${state.worldLog.length + 1}`,
    tick: state.tick,
    category: input.category,
    type: input.type,
    description: input.description,
  };
  if (input.data) entry.data = { ...input.data };
  state.worldLog.push(entry);
  return entry;
}

export class WorldInvariantError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`WorldState inválido:\n- ${problems.join('\n- ')}`);
    this.name = 'WorldInvariantError';
    this.problems = problems;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Coleta todos os problemas de integridade de um WorldState sem lançar na primeira falha. */
export function collectWorldStateProblems(input: unknown): string[] {
  const problems: string[] = [];
  if (!isRecord(input)) return ['estado não é um objeto'];
  const state = input as Partial<WorldState> & Record<string, unknown>;

  if (state.schemaVersion !== SCHEMA_VERSION) {
    problems.push(`schemaVersion inválido: ${String(state.schemaVersion)} (esperado ${SCHEMA_VERSION})`);
  }
  if (typeof state.worldId !== 'string' || state.worldId.length === 0) problems.push('worldId ausente');
  if (!isFiniteNumber(state.seed)) problems.push('seed inválido');
  if (!Number.isInteger(state.tick) || (state.tick as number) < 0) problems.push('tick inválido');

  const player = state.player;
  if (!isRecord(player) || !isFiniteNumber(player.x) || !isFiniteNumber(player.y)) {
    problems.push('player inválido');
  } else {
    const worldWidth = CHUNK_GRID.gridWidth * CHUNK_GRID.chunkSize;
    const worldHeight = CHUNK_GRID.gridHeight * CHUNK_GRID.chunkSize;
    if (player.x < 0 || player.y < 0 || player.x > worldWidth || player.y > worldHeight) {
      problems.push('player fora dos limites do mundo');
    }
    if (!isFiniteNumber(player.money) || player.money < 0) problems.push('player.money inválido');
    if (!isFiniteNumber(player.health) || player.health < 0 || player.health > 100) {
      problems.push('player.health fora do intervalo');
    }
    if (!isFiniteNumber(player.wanted) || player.wanted < 0 || player.wanted > 5) {
      problems.push('player.wanted fora do intervalo');
    }
    if (!Number.isInteger(player.workReadyAtTick) || (player.workReadyAtTick as number) < 0) {
      problems.push('player.workReadyAtTick inválido');
    }
    if (!Number.isInteger(player.robReadyAtTick) || (player.robReadyAtTick as number) < 0) {
      problems.push('player.robReadyAtTick inválido');
    }
    const stats = player.stats;
    if (!isRecord(stats)) {
      problems.push('player.stats ausente');
    } else {
      for (const key of [
        'shifts',
        'robberies',
        'contractsCompleted',
        'bribesPaid',
        'timesBusted',
        'moneyEarned',
        'moneySpent',
      ]) {
        const value = stats[key];
        if (!isFiniteNumber(value) || value < 0) problems.push(`player.stats.${key} inválido`);
      }
    }
    const contract = player.contract;
    if (contract !== null) {
      if (
        !isRecord(contract) ||
        typeof contract.id !== 'string' ||
        (contract.kind !== 'delivery' && contract.kind !== 'sabotage') ||
        typeof contract.issuer !== 'string' ||
        typeof contract.districtId !== 'string' ||
        !(contract.facilityId === null || typeof contract.facilityId === 'string') ||
        !isFiniteNumber(contract.reward) || contract.reward <= 0 ||
        !Number.isInteger(contract.expiresAtTick)
      ) {
        problems.push('player.contract inválido');
      }
    }
  }

  // Histórico
  const log = state.worldLog;
  if (!Array.isArray(log)) {
    problems.push('worldLog ausente');
  } else {
    const ids = new Set<string>();
    let lastTick = -1;
    for (let index = 0; index < log.length; index += 1) {
      const entry = log[index] as Partial<WorldLogEntry> | undefined;
      if (!isRecord(entry)) {
        problems.push(`worldLog[${index}] inválido`);
        continue;
      }
      if (typeof entry.id !== 'string' || ids.has(entry.id)) {
        problems.push(`worldLog[${index}] com id ausente ou duplicado`);
      } else {
        ids.add(entry.id);
      }
      if (!Number.isInteger(entry.tick) || (entry.tick as number) < lastTick) {
        problems.push(`worldLog[${index}] com tick fora de ordem`);
      } else {
        lastTick = entry.tick as number;
      }
      if (isFiniteNumber(state.tick) && (entry.tick as number) > (state.tick as number)) {
        problems.push(`worldLog[${index}] com tick maior que o tick atual`);
      }
    }
  }

  // Economia
  const economy = state.economy;
  if (!isRecord(economy) || !isRecord(economy.districts) || !Array.isArray(economy.routes)) {
    problems.push('economy ausente ou malformada');
  } else {
    if (!isFiniteNumber(economy.inflation) || economy.inflation < 0 || economy.inflation > 1) {
      problems.push('economy.inflation fora do intervalo');
    }
    for (const district of DISTRICTS) {
      const districtEconomy = economy.districts[district.id] as unknown;
      if (!isRecord(districtEconomy) || !isRecord((districtEconomy as { markets?: unknown }).markets)) {
        problems.push(`economy.districts.${district.id} ausente`);
        continue;
      }
      const markets = (districtEconomy as { markets: Record<string, unknown> }).markets;
      for (const resource of RESOURCE_KINDS) {
        const market = markets[resource] as Partial<MarketState> | undefined;
        if (!isRecord(market)) {
          problems.push(`economy.${district.id}.${resource} ausente`);
          continue;
        }
        if (!isFiniteNumber(market.stock) || !isFiniteNumber(market.capacity) || market.capacity <= 0) {
          problems.push(`economy.${district.id}.${resource} com stock/capacity inválido`);
        } else if (market.stock < 0 || market.stock > market.capacity + 1e-6) {
          problems.push(`economy.${district.id}.${resource} com stock fora do limite`);
        }
        if (!isFiniteNumber(market.price) || market.price <= 0) {
          problems.push(`economy.${district.id}.${resource} com preço inválido`);
        }
        if (!isFiniteNumber(market.basePrice) || market.basePrice <= 0) {
          problems.push(`economy.${district.id}.${resource} com basePrice inválido`);
        }
        if (typeof market.shortage !== 'boolean') {
          problems.push(`economy.${district.id}.${resource} com shortage inválido`);
        }
      }
    }
    economy.routes.forEach((route, index) => {
      if (
        !isRecord(route) ||
        typeof route.id !== 'string' ||
        typeof route.from !== 'string' ||
        typeof route.to !== 'string' ||
        typeof route.active !== 'boolean' ||
        (route.disruption !== null && route.disruption !== 'war')
      ) {
        problems.push(`economy.routes[${index}] inválida`);
      }
    });
  }

  // Infraestrutura
  const infrastructure = state.infrastructure;
  if (!isRecord(infrastructure) || !isRecord(infrastructure.facilities) || !isRecord(infrastructure.districts)) {
    problems.push('infrastructure ausente ou malformada');
  } else {
    for (const [facilityId, rawFacility] of Object.entries(infrastructure.facilities)) {
      const facility = rawFacility as Partial<FacilityState> | undefined;
      if (!isRecord(facility)) {
        problems.push(`facility ${facilityId} inválida`);
        continue;
      }
      if (!isFiniteNumber(facility.condition) || facility.condition < 0 || facility.condition > 1) {
        problems.push(`facility ${facilityId} com condição fora do intervalo`);
      }
      if (typeof facility.destroyed !== 'boolean' || typeof facility.operational !== 'boolean') {
        problems.push(`facility ${facilityId} com flags inválidas`);
      } else {
        if (facility.destroyed && (facility.condition !== 0 || facility.operational)) {
          problems.push(`facility ${facilityId} destruída com condição/operacional incoerentes`);
        }
        if (facility.destroyed && !Number.isInteger(facility.destroyedAtTick)) {
          problems.push(`facility ${facilityId} destruída sem destroyedAtTick`);
        }
      }
      if (!isFiniteNumber(facility.capacity) || facility.capacity <= 0) {
        problems.push(`facility ${facilityId} com capacidade inválida`);
      }
    }
    for (const district of DISTRICTS) {
      const districtInfra = infrastructure.districts[district.id] as unknown;
      if (!isRecord(districtInfra) || !isRecord((districtInfra as { services?: unknown }).services) || !isRecord((districtInfra as { outageActive?: unknown }).outageActive)) {
        problems.push(`infrastructure.districts.${district.id} ausente`);
        continue;
      }
      const services = (districtInfra as { services: Record<string, unknown> }).services;
      const outages = (districtInfra as { outageActive: Record<string, unknown> }).outageActive;
      for (const type of SERVICE_TYPES) {
        const level = services[type];
        if (!isFiniteNumber(level) || level < 0 || level > 1) {
          problems.push(`infrastructure.${district.id}.services.${type} inválido`);
        }
        if (typeof outages[type] !== 'boolean') {
          problems.push(`infrastructure.${district.id}.outageActive.${type} inválido`);
        }
      }
    }
  }

  // Política
  const politics = state.politics;
  if (!isRecord(politics) || !isRecord(politics.approval) || !Array.isArray(politics.laws) || !isRecord(politics.government)) {
    problems.push('politics ausente ou malformada');
  } else {
    if (!isFiniteNumber(politics.taxRate) || politics.taxRate < 0 || politics.taxRate > 0.6) {
      problems.push('politics.taxRate fora do intervalo');
    }
    if (!isFiniteNumber(politics.budget) || politics.budget < 0) problems.push('politics.budget inválido');
    if (!isFiniteNumber(politics.corruption) || politics.corruption < 0 || politics.corruption > 1) {
      problems.push('politics.corruption fora do intervalo');
    }
    for (const district of DISTRICTS) {
      const approval = politics.approval[district.id];
      if (!isFiniteNumber(approval) || approval < 0 || approval > 1) {
        problems.push(`politics.approval.${district.id} inválido`);
      }
      const crime = politics.recentCrime?.[district.id];
      if (!isFiniteNumber(crime) || crime < 0) {
        problems.push(`politics.recentCrime.${district.id} inválido`);
      }
    }
    politics.laws.forEach((law, index) => {
      if (!isRecord(law) || typeof law.id !== 'string' || typeof law.kind !== 'string' || typeof law.active !== 'boolean') {
        problems.push(`politics.laws[${index}] inválida`);
      }
    });
  }

  // Facções
  const factions = state.factions;
  if (!isRecord(factions) || !isRecord(factions.factions) || !isRecord(factions.districtSecurity)) {
    problems.push('factions ausente ou malformada');
  } else {
    for (const [factionId, rawFaction] of Object.entries(factions.factions)) {
      const faction = rawFaction as Partial<FactionState> | undefined;
      if (!isRecord(faction)) {
        problems.push(`faction ${factionId} inválida`);
        continue;
      }
      if (!isFiniteNumber(faction.treasury) || faction.treasury < 0) problems.push(`faction ${factionId} com treasury inválido`);
      if (!isFiniteNumber(faction.influence) || faction.influence < 0 || faction.influence > 1) {
        problems.push(`faction ${factionId} com influence inválida`);
      }
      if (!isFiniteNumber(faction.aggression) || faction.aggression < 0 || faction.aggression > 1) {
        problems.push(`faction ${factionId} com aggression inválida`);
      }
      if (typeof faction.defeated !== 'boolean') problems.push(`faction ${factionId} com defeated inválido`);
      if (faction.defeated && faction.atWarWith && faction.atWarWith.length > 0) {
        problems.push(`faction ${factionId} derrotada ainda em guerra`);
      }
      if (isRecord(faction.territory)) {
        for (const district of DISTRICTS) {
          const control = faction.territory[district.id];
          if (!isFiniteNumber(control) || control < 0 || control > 1) {
            problems.push(`faction ${factionId} território inválido em ${district.id}`);
          }
        }
      } else {
        problems.push(`faction ${factionId} sem territory`);
      }
      if (isRecord(faction.relations)) {
        for (const value of Object.values(faction.relations)) {
          if (!isFiniteNumber(value) || value < -1 || value > 1) {
            problems.push(`faction ${factionId} com relação inválida`);
          }
        }
      } else {
        problems.push(`faction ${factionId} sem relations`);
      }
    }
    for (const district of DISTRICTS) {
      const security = factions.districtSecurity[district.id];
      if (!isFiniteNumber(security) || security < 0 || security > 1) {
        problems.push(`factions.districtSecurity.${district.id} inválido`);
      }
    }
  }

  return problems;
}

/** Valida o WorldState e lança WorldInvariantError se algo estiver incoerente. */
export function assertValidWorldState(input: unknown): asserts input is WorldState {
  const problems = collectWorldStateProblems(input);
  if (problems.length > 0) throw new WorldInvariantError(problems);
}
