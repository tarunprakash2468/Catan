export const RESOURCE_TYPES = ['wood', 'brick', 'wool', 'wheat', 'ore'] as const;
export const TERRAIN_TYPES = ['forest', 'hills', 'pasture', 'fields', 'mountains', 'desert'] as const;
export const DEVELOPMENT_CARD_TYPES = ['knight', 'victoryPoint', 'monopoly', 'roadBuilding', 'invention'] as const;
export const SEAT_COLORS = ['red', 'blue', 'white', 'orange'] as const;
export const BUILD_COSTS = {
  road: { wood: 1, brick: 1, wool: 0, wheat: 0, ore: 0 },
  settlement: { wood: 1, brick: 1, wool: 1, wheat: 1, ore: 0 },
  city: { wood: 0, brick: 0, wool: 0, wheat: 2, ore: 3 },
  development: { wood: 0, brick: 0, wool: 1, wheat: 1, ore: 1 }
} as const;
export const RESOURCE_BY_TERRAIN = {
  forest: 'wood',
  hills: 'brick',
  pasture: 'wool',
  fields: 'wheat',
  mountains: 'ore',
  desert: null
} as const;

export type ResourceType = (typeof RESOURCE_TYPES)[number];
export type TerrainType = (typeof TERRAIN_TYPES)[number];
export type DevelopmentCardType = (typeof DEVELOPMENT_CARD_TYPES)[number];
export type SeatColor = (typeof SEAT_COLORS)[number];
export type SetupMode = 'variable' | 'fixedTutorial';
export type RoomStatus = 'lobby' | 'inProgress' | 'finished';
export type TurnPhase = 'lobby' | 'setup' | 'preRoll' | 'action' | 'gameOver';
export type BuildingType = 'settlement' | 'city';
export type TradeStatus = 'open' | 'accepted' | 'rejected' | 'countered' | 'cancelled';

export type ResourceCounts = Record<ResourceType, number>;

export interface RoomConfig {
  roomId: string;
  publicBaseUrl: string;
  seatCount: 3 | 4;
  setupMode: SetupMode;
  seed: string;
}

export interface DevelopmentCardInstance {
  id: string;
  type: DevelopmentCardType;
  acquiredTurn: number;
  revealed: boolean;
  played: boolean;
}

export interface PlayerState {
  id: string;
  name: string;
  seatColor: SeatColor | null;
  ready: boolean;
  connected: boolean;
  resources: ResourceCounts;
  developmentCards: DevelopmentCardInstance[];
  roadsRemaining: number;
  settlementsRemaining: number;
  citiesRemaining: number;
  playedKnights: number;
}

export interface HexState {
  id: string;
  q: number;
  r: number;
  x: number;
  y: number;
  terrain: TerrainType;
  numberToken: number | null;
  intersectionIds: string[];
  edgeIds: string[];
  hasRobber: boolean;
}

export interface IntersectionState {
  id: string;
  x: number;
  y: number;
  adjacentHexIds: string[];
  adjacentEdgeIds: string[];
  onCoast: boolean;
  portId: string | null;
}

export interface EdgeState {
  id: string;
  intersectionIds: [string, string];
  adjacentHexIds: string[];
  onCoast: boolean;
}

export interface BuildingState {
  playerId: string;
  type: BuildingType;
}

export interface RoadState {
  playerId: string;
}

export interface PortState {
  id: string;
  edgeId: string;
  intersectionIds: [string, string];
  rate: 2 | 3;
  resource: ResourceType | null;
}

export interface BoardState {
  hexes: Record<string, HexState>;
  intersections: Record<string, IntersectionState>;
  edges: Record<string, EdgeState>;
  ports: Record<string, PortState>;
  roads: Record<string, RoadState>;
  buildings: Record<string, BuildingState>;
  orderedHexIds: string[];
  orderedCoastalEdgeIds: string[];
  portSlotEdgeIds: string[];
}

export interface SetupState {
  mode: SetupMode;
  firstPlayerId: string | null;
  firstPlayerRolls: Array<{ playerId: string; roll: [number, number]; total: number; reroll: number }>;
  placementOrder: string[];
  placementIndex: number;
  pendingRoadOrigin: string | null;
}

export interface PendingTrade {
  offer: TradeOffer;
  participants: string[];
}

export interface TradeOffer {
  id: string;
  proposerId: string;
  responderId: string | null;
  offered: ResourceCounts;
  requested: ResourceCounts;
  status: TradeStatus;
  counterOf: string | null;
}

export type PendingPrompt =
  | null
  | { type: 'setupSettlement'; playerId: string; step: number }
  | { type: 'setupRoad'; playerId: string; originIntersectionId: string; step: number }
  | { type: 'discard'; playersToDiscard: Record<string, number> }
  | { type: 'moveRobber'; playerId: string; source: 'rolledSeven' | 'knight' }
  | { type: 'robPlayer'; playerId: string; source: 'rolledSeven' | 'knight'; hexId: string; candidatePlayerIds: string[] }
  | { type: 'roadBuilding'; playerId: string; remaining: number }
  | { type: 'monopoly'; playerId: string }
  | { type: 'invention'; playerId: string; remaining: number };

export interface AwardsState {
  longestRouteHolderId: string | null;
  longestRouteLength: number;
  largestArmyHolderId: string | null;
  largestArmySize: number;
}

export interface TurnState {
  number: number;
  activePlayerId: string | null;
  phase: TurnPhase;
  dice: [number, number] | null;
  rolledThisTurn: boolean;
  developmentCardPlayed: boolean;
}

export interface LogEntry {
  version: number;
  type: string;
  message: string;
}

export interface GameState {
  roomId: string;
  config: RoomConfig;
  version: number;
  status: RoomStatus;
  seed: string;
  rngState: number;
  players: Record<string, PlayerState>;
  playerOrder: string[];
  board: BoardState | null;
  bank: ResourceCounts;
  developmentDeck: DevelopmentCardType[];
  discardedDevelopmentCards: DevelopmentCardType[];
  turn: TurnState;
  setup: SetupState | null;
  pendingPrompt: PendingPrompt;
  pendingTrade: PendingTrade | null;
  awards: AwardsState;
  winnerId: string | null;
  eventLog: LogEntry[];
}

export interface PublicPlayerView {
  id: string;
  name: string;
  seatColor: SeatColor | null;
  ready: boolean;
  connected: boolean;
  resourceCount: number;
  developmentCardCount: number;
  visibleScore: number;
  trueScore?: number;
  playedKnights: number;
  roadsRemaining: number;
  settlementsRemaining: number;
  citiesRemaining: number;
  resources?: ResourceCounts;
  developmentCards?: DevelopmentCardInstance[];
}

export interface LegalActionsView {
  roadEdgeIds: string[];
  settlementIntersectionIds: string[];
  cityIntersectionIds: string[];
  robberHexIds: string[];
  robTargetPlayerIds: string[];
}

export interface GameView {
  roomId: string;
  config: RoomConfig;
  version: number;
  status: RoomStatus;
  viewerId: string;
  players: PublicPlayerView[];
  board: BoardState | null;
  bankResourceCounts: ResourceCounts;
  developmentDeckCount: number;
  turn: TurnState;
  setup: SetupState | null;
  pendingPrompt: PendingPrompt;
  pendingTrade: PendingTrade | null;
  awards: AwardsState;
  winnerId: string | null;
  eventLog: LogEntry[];
  legalActions: LegalActionsView;
}

export interface SnapshotEnvelope {
  roomId: string;
  version: number;
  state: GameState;
}

export interface RuleError {
  code: string;
  message: string;
}

export interface DomainEvent {
  id: string;
  roomId: string;
  version: number;
  ts: number;
  type: string;
  message: string;
  payload: unknown;
}

export interface EventDraft {
  type: string;
  message: string;
  payload: unknown;
}

export type PlayerIntent =
  | { type: 'claimSeat'; seatColor: SeatColor }
  | { type: 'releaseSeat' }
  | { type: 'setReady'; ready: boolean }
  | { type: 'startGame' }
  | { type: 'rollDice' }
  | { type: 'endTurn' }
  | { type: 'buildRoad'; edgeId: string }
  | { type: 'buildSettlement'; intersectionId: string }
  | { type: 'buildCity'; intersectionId: string }
  | { type: 'buyDevelopmentCard' }
  | { type: 'playDevelopmentCard'; cardId: string }
  | { type: 'submitDiscard'; cards: ResourceCounts }
  | { type: 'moveRobber'; hexId: string }
  | { type: 'robPlayer'; targetPlayerId: string }
  | { type: 'offerTrade'; responderId: string | null; offered: ResourceCounts; requested: ResourceCounts }
  | { type: 'cancelTrade' }
  | { type: 'respondTrade'; offerId: string; response: 'accept' | 'reject' | 'counter'; offered?: ResourceCounts; requested?: ResourceCounts }
  | { type: 'bankTrade'; give: ResourceType; receive: ResourceType; rate: number }
  | { type: 'chooseMonopoly'; resource: ResourceType }
  | { type: 'chooseInvention'; resources: [ResourceType, ResourceType] }
  | { type: 'declareVictory' };

export interface JoinPlayerInput {
  id: string;
  name: string;
}

export interface ResolveResult {
  events: EventDraft[];
}
