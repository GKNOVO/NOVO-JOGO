// Criação do estado inicial de Porto Érebo. Usado apenas para um mundo novo (nunca para "resetar" um save).

import { roundTo } from '../core/math.js';
import type { DistrictId, FacilityId, FactionId, FactionActionKind, ServiceType } from '../core/events.js';
import {
  CHUNK_GRID,
  CONSUMPTION,
  DEFAULT_SEED,
  DISTRICTS,
  FACTION_BLUEPRINTS,
  INITIAL_PLAYER_POSITION,
  INITIAL_POLITICS,
  PRODUCTION_RECIPES,
  RESOURCE_KINDS,
  SERVICE_TYPES,
  TRADE_ROUTES,
  WORLD_ID,
} from '../config/portoErebo.js';
import type {
  DistrictEconomyState,
  DistrictInfrastructureState,
  FacilityState,
  FactionState,
  MarketState,
  WorldState,
} from './schema.js';
import { SCHEMA_VERSION } from './schema.js';

/** Nível de serviço (0..1) de um tipo de infraestrutura, dado o conjunto de instalações. */
export function computeServiceLevel(facilities: FacilityState[], type: ServiceType): number {
  let totalCapacity = 0;
  let effectiveCapacity = 0;
  for (const facility of facilities) {
    if (facility.type !== type) continue;
    totalCapacity += facility.capacity;
    if (!facility.destroyed && facility.operational) {
      effectiveCapacity += facility.capacity * facility.condition;
    }
  }
  if (totalCapacity <= 0) return 0;
  return roundTo(effectiveCapacity / totalCapacity, 5);
}

export function createInitialWorld(seed: number = DEFAULT_SEED): WorldState {
  // Economia
  const economyDistricts: Record<DistrictId, DistrictEconomyState> = {};
  for (const district of DISTRICTS) {
    const markets = {} as Record<(typeof RESOURCE_KINDS)[number], MarketState>;
    for (const resource of RESOURCE_KINDS) {
      const blueprint = district.markets[resource];
      markets[resource] = {
        stock: blueprint.initialStock,
        capacity: blueprint.capacity,
        price: blueprint.basePrice,
        basePrice: blueprint.basePrice,
        shortage: false,
      };
    }
    economyDistricts[district.id] = { markets };
  }

  // Infraestrutura
  const facilities: Record<FacilityId, FacilityState> = {};
  for (const district of DISTRICTS) {
    for (const facility of district.facilities) {
      facilities[facility.id] = {
        id: facility.id,
        districtId: district.id,
        type: facility.type,
        name: facility.name,
        condition: facility.condition,
        operational: facility.condition > 0.15,
        destroyed: false,
        destroyedAtTick: null,
        degradedReported: facility.condition < 0.5,
        capacity: facility.capacity,
      };
    }
  }
  const infrastructureDistricts: Record<DistrictId, DistrictInfrastructureState> = {};
  for (const district of DISTRICTS) {
    const districtFacilities = Object.values(facilities).filter((facility) => facility.districtId === district.id);
    const services = {} as Record<ServiceType, number>;
    const outageActive = {} as Record<ServiceType, boolean>;
    for (const type of SERVICE_TYPES) {
      const level = computeServiceLevel(districtFacilities, type);
      services[type] = level;
      outageActive[type] = level < 0.5;
    }
    infrastructureDistricts[district.id] = { services, outageActive };
  }

  // Facções
  const factions: Record<FactionId, FactionState> = {};
  for (const blueprint of FACTION_BLUEPRINTS) {
    factions[blueprint.id] = {
      id: blueprint.id,
      name: blueprint.name,
      leaderName: blueprint.leaderName,
      leaderAlive: true,
      treasury: blueprint.treasury,
      influence: blueprint.influence,
      aggression: blueprint.aggression,
      territory: { ...blueprint.territory },
      relations: { ...blueprint.relations },
      atWarWith: [],
      defeated: false,
      defeatedAtTick: null,
    };
  }
  const districtSecurity: Record<DistrictId, number> = {};
  for (const district of DISTRICTS) districtSecurity[district.id] = 0.35;

  const approval: Record<DistrictId, number> = {};
  const recentCrime: Record<DistrictId, number> = {};
  for (const district of DISTRICTS) {
    approval[district.id] = INITIAL_POLITICS.approval[district.id] ?? 0.5;
    recentCrime[district.id] = 0;
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    worldId: WORLD_ID,
    seed,
    tick: 0,
    player: {
      x: INITIAL_PLAYER_POSITION.x,
      y: INITIAL_PLAYER_POSITION.y,
      // Recursos iniciais do jogador (condição inicial do mundo novo, nunca reaplicada a um save).
      money: 120,
      health: 100,
      wanted: 0,
      contract: null,
      workReadyAtTick: 0,
      robReadyAtTick: 0,
      stats: {
        shifts: 0,
        robberies: 0,
        contractsCompleted: 0,
        bribesPaid: 0,
        timesBusted: 0,
        moneyEarned: 0,
        moneySpent: 0,
      },
    },
    economy: {
      districts: economyDistricts,
      routes: TRADE_ROUTES.map((route) => ({
        id: route.id,
        from: route.from,
        to: route.to,
        resource: route.resource,
        volumePerTick: route.volumePerTick,
        active: true,
        disruption: null,
      })),
      inflation: 0,
    },
    infrastructure: {
      facilities,
      districts: infrastructureDistricts,
    },
    politics: {
      taxRate: INITIAL_POLITICS.taxRate,
      approval,
      budget: INITIAL_POLITICS.budget,
      corruption: INITIAL_POLITICS.corruption,
      laws: [],
      recentCrime,
      lastElectionTick: 0,
      government: { form: 'council', method: 'initial', sinceTick: 0 },
    },
    factions: {
      factions,
      districtSecurity,
    },
    worldLog: [],
  };
}

// Referências usadas por outros módulos (evita importar config em vários lugares).
export { CHUNK_GRID, CONSUMPTION, DISTRICTS, PRODUCTION_RECIPES, SERVICE_TYPES };
export type { FactionActionKind };
