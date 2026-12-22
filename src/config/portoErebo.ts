// Configuração estática de Porto Érebo (dados do mundo, não estado da simulação).
// Preços, leis, territórios e status de infraestrutura vivem no WorldState dinâmico.

import type {
  DistrictId,
  FacilityId,
  FactionId,
  FactionActionKind,
  ServiceType,
  ResourceKind,
} from '../core/events.js';

export const DEFAULT_SEED = 20261222;

export interface ChunkGridView {
  chunkSize: number;
  gridWidth: number;
  gridHeight: number;
  fullRadiusChunks: number;
  statisticalRadiusChunks: number;
}

/** Grade espacial do mundo (8x8 chunks de 128 unidades = 1024x1024 unidades). */
export const CHUNK_GRID: ChunkGridView = {
  chunkSize: 128,
  gridWidth: 8,
  gridHeight: 8,
  fullRadiusChunks: 1.5,
  statisticalRadiusChunks: 4.0,
};

export interface MarketBlueprint {
  capacity: number;
  initialStock: number;
  basePrice: number;
}

export interface FacilityBlueprint {
  id: FacilityId;
  type: ServiceType;
  name: string;
  capacity: number;
  condition: number;
}

export interface DistrictBlueprint {
  id: DistrictId;
  name: string;
  population: number;
  chunk: { cx: number; cy: number };
  neighbors: DistrictId[];
  markets: Record<ResourceKind, MarketBlueprint>;
  facilities: FacilityBlueprint[];
}

export interface ProductionRecipe {
  resource: ResourceKind;
  /** Produção nominal por tick com infraestrutura a 100% e preço de equilíbrio. */
  outputPerTick: number;
  /** Insumos consumidos por tick na produção nominal. */
  consumes?: Partial<Record<ResourceKind, number>>;
  /** Serviços de infraestrutura exigidos (multiplicam a produção pelo nível de serviço). */
  services?: ServiceType[];
}

export interface TradeRouteBlueprint {
  id: string;
  from: DistrictId;
  to: DistrictId;
  resource: ResourceKind;
  volumePerTick: number;
}

export interface FactionBlueprint {
  id: FactionId;
  name: string;
  leaderName: string;
  treasury: number;
  influence: number;
  aggression: number;
  territory: Record<DistrictId, number>;
  relations: Record<FactionId, number>;
}

export const RESOURCE_KINDS: readonly ResourceKind[] = ['food', 'goods', 'rawMaterials'];
export const SERVICE_TYPES: readonly ServiceType[] = ['power', 'water', 'transport', 'comms'];

export const RESOURCE_LABELS: Record<ResourceKind, string> = {
  food: 'alimentos',
  goods: 'bens manufaturados',
  rawMaterials: 'matérias-primas',
};

export const SERVICE_LABELS: Record<ServiceType, string> = {
  power: 'energia elétrica',
  water: 'abastecimento de água',
  transport: 'transporte',
  comms: 'comunicações',
};

export const ACTION_LABELS: Record<FactionActionKind, string> = {
  extortion: 'extorsão',
  robbery: 'roubo',
  sabotage: 'sabotagem',
  trafficking: 'tráfico',
  bribery: 'suborno',
  expand: 'expansão territorial',
  attack: 'ataque armado',
};

export const DISTRICTS: DistrictBlueprint[] = [
  {
    id: 'downtown',
    name: 'Centro',
    population: 48000,
    chunk: { cx: 3, cy: 3 },
    neighbors: ['harbor', 'industrial'],
    markets: {
      food: { capacity: 160, initialStock: 130, basePrice: 2.0 },
      goods: { capacity: 140, initialStock: 95, basePrice: 5.0 },
      rawMaterials: { capacity: 120, initialStock: 60, basePrice: 1.2 },
    },
    facilities: [
      { id: 'substation-downtown', type: 'power', name: 'Subestação do Centro', capacity: 110, condition: 0.85 },
      { id: 'waterworks-downtown', type: 'water', name: 'Estação de Tratamento do Centro', capacity: 90, condition: 0.8 },
      { id: 'metro-downtown', type: 'transport', name: 'Metrô do Centro', capacity: 80, condition: 0.9 },
      { id: 'relay-downtown', type: 'comms', name: 'Central de Comunicações do Centro', capacity: 100, condition: 0.95 },
    ],
  },
  {
    id: 'harbor',
    name: 'Porto',
    population: 30000,
    chunk: { cx: 2, cy: 5 },
    neighbors: ['downtown', 'industrial'],
    markets: {
      food: { capacity: 180, initialStock: 130, basePrice: 2.0 },
      goods: { capacity: 100, initialStock: 70, basePrice: 5.0 },
      rawMaterials: { capacity: 160, initialStock: 110, basePrice: 1.2 },
    },
    facilities: [
      { id: 'grid-harbor', type: 'power', name: 'Rede Elétrica do Porto', capacity: 130, condition: 0.9 },
      { id: 'water-harbor', type: 'water', name: 'Estação de Água do Porto', capacity: 80, condition: 0.75 },
      { id: 'docks-harbor', type: 'transport', name: 'Cais e Docas do Porto', capacity: 150, condition: 0.85 },
      { id: 'radio-harbor', type: 'comms', name: 'Rádio do Porto', capacity: 70, condition: 0.8 },
    ],
  },
  {
    id: 'industrial',
    name: 'Distrito Industrial',
    population: 34000,
    chunk: { cx: 5, cy: 5 },
    neighbors: ['downtown', 'harbor'],
    markets: {
      food: { capacity: 150, initialStock: 105, basePrice: 2.0 },
      goods: { capacity: 160, initialStock: 110, basePrice: 5.0 },
      rawMaterials: { capacity: 200, initialStock: 140, basePrice: 1.2 },
    },
    facilities: [
      { id: 'plant-industrial', type: 'power', name: 'Usina do Distrito Industrial', capacity: 220, condition: 0.8 },
      { id: 'water-industrial', type: 'water', name: 'Estação de Água Industrial', capacity: 130, condition: 0.7 },
      { id: 'freight-industrial', type: 'transport', name: 'Pátio de Cargas Industrial', capacity: 170, condition: 0.8 },
      { id: 'relay-industrial', type: 'comms', name: 'Central de Comunicações Industrial', capacity: 60, condition: 0.7 },
    ],
  },
];

/**
 * Produção nominal por distrito. Somada, iguala o consumo nominal total,
 * para que o equilíbrio de preços estabilize os estoques próximos ao alvo.
 */
export const PRODUCTION_RECIPES: Record<DistrictId, ProductionRecipe[]> = {
  downtown: [],
  harbor: [
    { resource: 'food', outputPerTick: 30, services: ['power', 'water'] },
    { resource: 'rawMaterials', outputPerTick: 6, services: ['power'] },
    { resource: 'goods', outputPerTick: 5, services: ['power', 'transport'] },
  ],
  industrial: [
    { resource: 'food', outputPerTick: 14, services: ['power', 'water'] },
    { resource: 'rawMaterials', outputPerTick: 3.5, services: ['power'] },
    {
      resource: 'goods',
      outputPerTick: 14,
      consumes: { rawMaterials: 10 },
      services: ['power', 'water'],
    },
  ],
};

/** Consumo nominal por distrito (alimentos e bens). */
export const CONSUMPTION: Record<DistrictId, Partial<Record<ResourceKind, number>>> = {
  downtown: { food: 14, goods: 6 },
  harbor: { food: 9, goods: 4 },
  industrial: { food: 10, goods: 4 },
};

export const TRADE_ROUTES: TradeRouteBlueprint[] = [
  { id: 'route-food-harbor-downtown', from: 'harbor', to: 'downtown', resource: 'food', volumePerTick: 18 },
  { id: 'route-goods-industrial-downtown', from: 'industrial', to: 'downtown', resource: 'goods', volumePerTick: 8 },
  { id: 'route-materials-harbor-industrial', from: 'harbor', to: 'industrial', resource: 'rawMaterials', volumePerTick: 6 },
];

export const FACTION_BLUEPRINTS: FactionBlueprint[] = [
  {
    id: 'dock-syndicate',
    name: 'Sindicato do Cais',
    leaderName: 'Mara Vilar',
    treasury: 800,
    influence: 0.55,
    aggression: 0.5,
    territory: { downtown: 0.15, harbor: 0.55, industrial: 0.05 },
    relations: { 'iron-brotherhood': -0.3 },
  },
  {
    id: 'iron-brotherhood',
    name: 'Irmandade do Ferro',
    leaderName: 'Damião Ferro',
    treasury: 600,
    influence: 0.45,
    aggression: 0.6,
    territory: { downtown: 0.05, harbor: 0.1, industrial: 0.5 },
    relations: { 'dock-syndicate': -0.3 },
  },
];

export const INITIAL_POLITICS = {
  taxRate: 0.12,
  budget: 900,
  corruption: 0.18,
  approval: { downtown: 0.6, harbor: 0.55, industrial: 0.5 } as Record<DistrictId, number>,
};

export const WORLD_ID = 'porto-erebo';

/** Posição inicial do jogador: centro do chunk do Centro. */
export const INITIAL_PLAYER_POSITION = {
  x: (DISTRICTS[0].chunk.cx + 0.5) * CHUNK_GRID.chunkSize,
  y: (DISTRICTS[0].chunk.cy + 0.5) * CHUNK_GRID.chunkSize,
};
