// Mapa de eventos de domínio do ZERO-SUM.
// Este é o contrato que conecta os 4 pilares (economia, política, facções e infraestrutura).

export type DistrictId = string;
export type FactionId = string;
export type FacilityId = string;
export type ChunkKey = string;

export type ResourceKind = 'food' | 'goods' | 'rawMaterials';
export type ServiceType = 'power' | 'water' | 'transport' | 'comms';
export type SimulationLayer = 'full' | 'statistical' | 'dormant';
export type FactionActionKind =
  | 'extortion'
  | 'robbery'
  | 'sabotage'
  | 'trafficking'
  | 'bribery'
  | 'expand'
  | 'attack';
export type LawKind = 'antiCrime' | 'emergencySecurity' | 'martialLaw' | 'lenient' | 'taxCut';
export type GovernmentMethod = 'initial' | 'election' | 'coup';
export type GovernmentForm = 'council' | 'junta';
export type DamageCause = 'wear' | 'sabotage' | 'collapse';
export type PlayerActionKind = 'work' | 'robbery' | 'heal' | 'bribe' | 'sabotage' | 'delivery';
export type CrimeKind = 'robbery' | 'sabotage';
export type ContractKind = 'delivery' | 'sabotage';

export interface DomainEventMap {
  'world/tick': { tick: number };
  'player/moved': { x: number; y: number };

  'chunk/activated': {
    chunkKey: ChunkKey;
    cx: number;
    cy: number;
    districtId: DistrictId;
    layer: SimulationLayer;
  };
  'chunk/deactivated': { chunkKey: ChunkKey; cx: number; cy: number; districtId: DistrictId };
  'chunk/layer-changed': {
    chunkKey: ChunkKey;
    cx: number;
    cy: number;
    districtId: DistrictId;
    from: SimulationLayer;
    to: SimulationLayer;
  };

  'infra/facility-damaged': {
    facilityId: FacilityId;
    districtId: DistrictId;
    facilityType: ServiceType;
    condition: number;
    cause: DamageCause;
  };
  'infra/facility-destroyed': {
    facilityId: FacilityId;
    districtId: DistrictId;
    facilityType: ServiceType;
    cause: DamageCause;
  };
  'infra/facility-repaired': {
    facilityId: FacilityId;
    districtId: DistrictId;
    condition: number;
    amountSpent: number;
  };
  'infra/outage': { districtId: DistrictId; serviceType: ServiceType; serviceLevel: number };
  'infra/service-restored': { districtId: DistrictId; serviceType: ServiceType; serviceLevel: number };

  'economy/tax-revenue': { districtId: DistrictId; amount: number };
  'economy/price-changed': {
    districtId: DistrictId;
    resource: ResourceKind;
    oldPrice: number;
    newPrice: number;
    reason: 'market';
  };
  'economy/shortage-started': { districtId: DistrictId; resource: ResourceKind; severity: number };
  'economy/shortage-ended': { districtId: DistrictId; resource: ResourceKind };
  'economy/trade-disrupted': {
    routeId: string;
    from: DistrictId;
    to: DistrictId;
    reason: 'war';
  };
  'economy/trade-restored': { routeId: string; from: DistrictId; to: DistrictId };

  'politics/tax-changed': {
    districtId: DistrictId | 'all';
    oldRate: number;
    newRate: number;
    reason: 'budget-pressure' | 'popular-unrest' | 'surplus' | 'coup' | 'election';
  };
  'politics/law-enacted': { lawId: string; kind: LawKind; districtId: DistrictId | 'all' };
  'politics/approval-changed': {
    districtId: DistrictId;
    oldApproval: number;
    newApproval: number;
    reason: string;
  };
  'politics/budget-allocated': {
    districtId: DistrictId;
    amount: number;
    purpose: 'infrastructure';
  };
  'politics/government-changed': {
    method: 'election' | 'coup';
    form: GovernmentForm;
    approval: number;
    corruption: number;
  };

  'faction/action': {
    factionId: FactionId;
    kind: FactionActionKind;
    districtId: DistrictId;
    intensity: number;
    facilityId?: FacilityId;
  };
  'faction/territory-changed': {
    factionId: FactionId;
    districtId: DistrictId;
    oldControl: number;
    newControl: number;
    reason: 'expansion' | 'war' | 'collapse';
  };
  'faction/war-declared': { attacker: FactionId; defender: FactionId; districtId: DistrictId };
  'faction/war-ended': { winner: FactionId; loser: FactionId; districtId: DistrictId };
  'faction/leader-killed': {
    factionId: FactionId;
    leaderName: string;
    districtId: DistrictId;
    byFactionId: FactionId;
  };
  'faction/defeated': { factionId: FactionId; byFactionId: FactionId };

  'player/action': {
    kind: PlayerActionKind;
    districtId: DistrictId;
    amount: number;
  };
  'crime/committed': {
    kind: CrimeKind;
    districtId: DistrictId;
    amount: number;
    factionId?: FactionId;
    facilityId?: FacilityId;
  };
  'player/contract-accepted': { contractId: string; kind: ContractKind; issuer: string; reward: number };
  'player/contract-completed': { contractId: string; kind: ContractKind; reward: number };
  'player/contract-expired': { contractId: string };
  'player/busted': { districtId: DistrictId; fine: number };
}

export type DomainEventType = keyof DomainEventMap;
export type EventPayload<K extends DomainEventType> = DomainEventMap[K];

export interface EventMeta {
  type: DomainEventType;
  /** Número sequencial da publicação dentro deste barramento. */
  sequence: number;
}
