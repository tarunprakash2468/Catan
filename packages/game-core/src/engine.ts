import { createBoardStateAssignmentsOrder, createFixedTutorialBoard, createResourceBank, createVariableLayout } from './fixtures.js';
import { nextRandomInt } from './rng.js';
import type {
  AwardsState,
  BoardState,
  BuildingState,
  DevelopmentCardInstance,
  DevelopmentCardType,
  DomainEvent,
  EventDraft,
  GameState,
  JoinPlayerInput,
  PendingPrompt,
  PendingTrade,
  PlayerIntent,
  PlayerState,
  ResourceCounts,
  ResourceType,
  ResolveResult,
  RoomConfig,
  RuleError,
  SeatColor,
  SetupState,
  TradeOffer,
  TurnState
} from './types.js';
import {
  BUILD_COSTS,
  DEVELOPMENT_CARD_TYPES,
  RESOURCE_BY_TERRAIN,
  RESOURCE_TYPES,
  SEAT_COLORS
} from './types.js';
import {
  addResourceCounts,
  canAfford,
  cloneResourceCounts,
  emptyResourceCounts,
  fromResourceEntries,
  hasAnyResources,
  listResources,
  normalizeCounts,
  resourceCountTotal,
  sameResourceTrade,
  subtractResourceCounts
} from './utils.js';
import { hashSeed } from './rng.js';

class EngineRuleError extends Error implements RuleError {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function fail(code: string, message: string): never {
  throw new EngineRuleError(code, message);
}

function createPlayerState(input: JoinPlayerInput): PlayerState {
  return {
    id: input.id,
    name: input.name,
    seatColor: null,
    ready: false,
    connected: true,
    resources: emptyResourceCounts(),
    developmentCards: [],
    roadsRemaining: 15,
    settlementsRemaining: 5,
    citiesRemaining: 4,
    playedKnights: 0
  };
}

export function createInitialGameState(config: RoomConfig): GameState {
  return {
    roomId: config.roomId,
    config,
    version: 0,
    status: 'lobby',
    seed: config.seed,
    rngState: hashSeed(config.seed),
    players: {},
    playerOrder: [],
    board: null,
    bank: createResourceBank(),
    developmentDeck: [],
    discardedDevelopmentCards: [],
    turn: {
      number: 0,
      activePlayerId: null,
      phase: 'lobby',
      dice: null,
      rolledThisTurn: false,
      developmentCardPlayed: false
    },
    setup: null,
    pendingPrompt: null,
    pendingTrade: null,
    awards: {
      longestRouteHolderId: null,
      longestRouteLength: 0,
      largestArmyHolderId: null,
      largestArmySize: 0
    },
    winnerId: null,
    eventLog: []
  };
}

export function createPlayerJoinedDraft(input: JoinPlayerInput): EventDraft {
  return {
    type: 'playerJoined',
    message: `${input.name} joined the room.`,
    payload: {
      player: createPlayerState(input)
    }
  };
}

export function createConnectionDraft(playerId: string, connected: boolean): EventDraft {
  return {
    type: 'playerConnectionSet',
    message: connected ? 'Player reconnected.' : 'Player disconnected.',
    payload: {
      playerId,
      connected
    }
  };
}

export function materializeEventDrafts(roomId: string, currentVersion: number, drafts: EventDraft[], ts = Date.now()): DomainEvent[] {
  return drafts.map((draft, index) => ({
    id: `${roomId}:${currentVersion + index + 1}`,
    roomId,
    version: currentVersion + index + 1,
    ts,
    type: draft.type,
    message: draft.message,
    payload: draft.payload
  }));
}

function appendLog(state: GameState, event: DomainEvent): void {
  state.eventLog = [...state.eventLog, { version: event.version, type: event.type, message: event.message }].slice(-250);
}

function applyMutation(state: GameState, type: string, payload: unknown): GameState {
  const next = structuredClone(state) as GameState;
  switch (type) {
    case 'playerJoined': {
      const { player } = payload as { player: PlayerState };
      next.players[player.id] = player;
      if (!next.playerOrder.includes(player.id)) {
        next.playerOrder.push(player.id);
      }
      return next;
    }
    case 'playerConnectionSet': {
      const { playerId, connected } = payload as { playerId: string; connected: boolean };
      if (next.players[playerId]) {
        next.players[playerId].connected = connected;
      }
      return next;
    }
    case 'seatClaimed': {
      const { playerId, seatColor } = payload as { playerId: string; seatColor: SeatColor };
      next.players[playerId].seatColor = seatColor;
      next.players[playerId].ready = false;
      return next;
    }
    case 'seatReleased': {
      const { playerId } = payload as { playerId: string };
      next.players[playerId].seatColor = null;
      next.players[playerId].ready = false;
      return next;
    }
    case 'playerReadySet': {
      const { playerId, ready } = payload as { playerId: string; ready: boolean };
      next.players[playerId].ready = ready;
      return next;
    }
    case 'gamePrepared': {
      const prepared = payload as {
        board: BoardState;
        bank: ResourceCounts;
        developmentDeck: DevelopmentCardType[];
        players: Record<string, PlayerState>;
        turn: TurnState;
        setup: SetupState | null;
        status: GameState['status'];
        pendingPrompt: PendingPrompt;
      };
      next.board = prepared.board;
      next.bank = prepared.bank;
      next.developmentDeck = prepared.developmentDeck;
      next.players = prepared.players;
      next.turn = prepared.turn;
      next.setup = prepared.setup;
      next.status = prepared.status;
      next.pendingPrompt = prepared.pendingPrompt;
      next.pendingTrade = null;
      next.winnerId = null;
      next.awards = {
        longestRouteHolderId: null,
        longestRouteLength: 0,
        largestArmyHolderId: null,
        largestArmySize: 0
      };
      return next;
    }
    case 'resourcesChanged': {
      const { playerDeltas, bankDelta } = payload as { playerDeltas: Record<string, ResourceCounts>; bankDelta: ResourceCounts };
      for (const [playerId, delta] of Object.entries(playerDeltas)) {
        if (next.players[playerId]) {
          next.players[playerId].resources = addResourceCounts(next.players[playerId].resources, delta);
        }
      }
      next.bank = addResourceCounts(next.bank, bankDelta);
      return next;
    }
    case 'roadPlaced': {
      const { edgeId, playerId } = payload as { edgeId: string; playerId: string };
      if (!next.board) {
        return next;
      }
      next.board.roads[edgeId] = { playerId };
      next.players[playerId].roadsRemaining -= 1;
      return next;
    }
    case 'buildingPlaced': {
      const { intersectionId, playerId, buildingType } = payload as {
        intersectionId: string;
        playerId: string;
        buildingType: BuildingState['type'];
      };
      if (!next.board) {
        return next;
      }
      if (buildingType === 'settlement') {
        next.board.buildings[intersectionId] = { playerId, type: 'settlement' };
        next.players[playerId].settlementsRemaining -= 1;
      } else {
        next.board.buildings[intersectionId] = { playerId, type: 'city' };
        next.players[playerId].settlementsRemaining += 1;
        next.players[playerId].citiesRemaining -= 1;
      }
      return next;
    }
    case 'developmentCardBought': {
      const { playerId, card, nextDeck } = payload as {
        playerId: string;
        card: DevelopmentCardInstance;
        nextDeck: DevelopmentCardType[];
      };
      next.players[playerId].developmentCards.push(card);
      next.developmentDeck = nextDeck;
      return next;
    }
    case 'developmentCardsUpdated': {
      const { playerId, cards, discardedCardType } = payload as {
        playerId: string;
        cards: DevelopmentCardInstance[];
        discardedCardType?: DevelopmentCardType;
      };
      next.players[playerId].developmentCards = cards;
      if (discardedCardType) {
        next.discardedDevelopmentCards.push(discardedCardType);
      }
      return next;
    }
    case 'knightsUpdated': {
      const { playerId, playedKnights } = payload as { playerId: string; playedKnights: number };
      next.players[playerId].playedKnights = playedKnights;
      return next;
    }
    case 'robberMoved': {
      const { hexId } = payload as { hexId: string };
      if (!next.board) {
        return next;
      }
      for (const hex of Object.values(next.board.hexes)) {
        hex.hasRobber = hex.id === hexId;
      }
      return next;
    }
    case 'promptSet': {
      const { prompt } = payload as { prompt: PendingPrompt };
      next.pendingPrompt = prompt;
      return next;
    }
    case 'tradeUpdated': {
      const { trade } = payload as { trade: PendingTrade | null };
      next.pendingTrade = trade;
      return next;
    }
    case 'turnUpdated': {
      const { turn } = payload as { turn: Partial<TurnState> };
      next.turn = {
        ...next.turn,
        ...turn
      };
      return next;
    }
    case 'setupUpdated': {
      const { setup } = payload as { setup: SetupState | null };
      next.setup = setup;
      return next;
    }
    case 'awardsUpdated': {
      const { awards } = payload as { awards: AwardsState };
      next.awards = awards;
      return next;
    }
    case 'winnerSet': {
      const { winnerId } = payload as { winnerId: string };
      next.winnerId = winnerId;
      next.status = 'finished';
      next.turn.phase = 'gameOver';
      next.pendingPrompt = null;
      next.pendingTrade = null;
      return next;
    }
    case 'rngStateUpdated': {
      const { rngState } = payload as { rngState: number };
      next.rngState = rngState;
      return next;
    }
    default:
      return next;
  }
}

export function applyEvent(state: GameState, event: DomainEvent): GameState {
  const next = applyMutation(state, event.type, event.payload);
  next.version = event.version;
  appendLog(next, event);
  return next;
}

export function reduceEvents(state: GameState, events: DomainEvent[]): GameState {
  return events.reduce((current, event) => applyEvent(current, event), state);
}

function reduceDrafts(state: GameState, drafts: EventDraft[]): GameState {
  return drafts.reduce((current, draft, index) => {
    const event: DomainEvent = {
      id: `draft:${index + 1}`,
      roomId: state.roomId,
      version: current.version + 1,
      ts: 0,
      type: draft.type,
      message: draft.message,
      payload: draft.payload
    };
    return applyEvent(current, event);
  }, state);
}

function getAllowedSeatColors(state: GameState): SeatColor[] {
  return state.config.seatCount === 3 ? ['red', 'blue', 'white'] : [...SEAT_COLORS];
}

function getSeatedPlayerIds(state: GameState): string[] {
  return state.playerOrder
    .filter((playerId) => state.players[playerId]?.seatColor)
    .sort((left, right) => {
      const leftColor = state.players[left].seatColor!;
      const rightColor = state.players[right].seatColor!;
      return getAllowedSeatColors(state).indexOf(leftColor) - getAllowedSeatColors(state).indexOf(rightColor);
    });
}

function getPlayerBySeatColor(state: GameState, seatColor: SeatColor): PlayerState | undefined {
  return Object.values(state.players).find((player) => player.seatColor === seatColor);
}

function assertCanJoin(state: GameState, input: JoinPlayerInput): void {
  if (state.players[input.id]) {
    fail('duplicate_player', 'Player already exists in this room.');
  }
}

function assertPlayerExists(state: GameState, playerId: string): PlayerState {
  const player = state.players[playerId];
  if (!player) {
    fail('unknown_player', 'Unknown player.');
  }
  return player;
}

function assertActivePlayer(state: GameState, playerId: string): PlayerState {
  const player = assertPlayerExists(state, playerId);
  if (state.turn.activePlayerId !== playerId) {
    fail('not_active_player', 'Only the active player may take that action.');
  }
  return player;
}

function assertSeatedPlayer(state: GameState, playerId: string): PlayerState {
  const player = assertPlayerExists(state, playerId);
  if (!player.seatColor) {
    fail('not_seated', 'Choose a seat first.');
  }
  return player;
}

function assertBoard(state: GameState): BoardState {
  if (!state.board) {
    fail('missing_board', 'The board is not ready yet.');
  }
  return state.board;
}

function assertNoBlockingPrompt(state: GameState, allowedTypes: string[] = []): void {
  if (!state.pendingPrompt) {
    return;
  }
  if (allowedTypes.includes(state.pendingPrompt.type)) {
    return;
  }
  fail('prompt_pending', 'Resolve the current prompt first.');
}

function assertNoPendingTrade(state: GameState, allowed = false): void {
  if (state.pendingTrade && !allowed) {
    fail('trade_pending', 'Resolve the current trade first.');
  }
}

function makePlayerDeltas(): Record<string, ResourceCounts> {
  return {};
}

function ensurePlayerDelta(map: Record<string, ResourceCounts>, playerId: string): ResourceCounts {
  if (!map[playerId]) {
    map[playerId] = emptyResourceCounts();
  }
  return map[playerId];
}

function deltaForResources(map: Record<string, ResourceCounts>, playerId: string, delta: Partial<ResourceCounts>): void {
  const current = ensurePlayerDelta(map, playerId);
  for (const resource of RESOURCE_TYPES) {
    current[resource] += delta[resource] ?? 0;
  }
}

function countBuildings(state: GameState, playerId: string, type: BuildingState['type']): number {
  const board = assertBoard(state);
  return Object.values(board.buildings).filter((building) => building.playerId === playerId && building.type === type).length;
}

function getVisibleScore(state: GameState, playerId: string): number {
  const settlements = countBuildings(state, playerId, 'settlement');
  const cities = countBuildings(state, playerId, 'city');
  const awards =
    (state.awards.longestRouteHolderId === playerId ? 2 : 0) +
    (state.awards.largestArmyHolderId === playerId ? 2 : 0);
  const revealedVpCards = state.players[playerId].developmentCards.filter((card) => card.type === 'victoryPoint' && card.revealed).length;
  return settlements + cities * 2 + awards + revealedVpCards;
}

export function getTrueScore(state: GameState, playerId: string): number {
  const hiddenVpCards = state.players[playerId].developmentCards.filter((card) => card.type === 'victoryPoint').length;
  const settlements = countBuildings(state, playerId, 'settlement');
  const cities = countBuildings(state, playerId, 'city');
  const awards =
    (state.awards.longestRouteHolderId === playerId ? 2 : 0) +
    (state.awards.largestArmyHolderId === playerId ? 2 : 0);
  return settlements + cities * 2 + awards + hiddenVpCards;
}

function getAdjacentIntersectionIds(board: BoardState, intersectionId: string): string[] {
  return board.intersections[intersectionId].adjacentEdgeIds.map((edgeId) => {
    const edge = board.edges[edgeId];
    return edge.intersectionIds[0] === intersectionId ? edge.intersectionIds[1] : edge.intersectionIds[0];
  });
}

export function getLegalSettlementIntersectionIds(state: GameState, playerId: string, initialPlacement = false): string[] {
  const board = assertBoard(state);
  return Object.values(board.intersections)
    .filter((intersection) => {
      if (board.buildings[intersection.id]) {
        return false;
      }
      if (getAdjacentIntersectionIds(board, intersection.id).some((adjacentId) => board.buildings[adjacentId])) {
        return false;
      }
      if (initialPlacement) {
        return true;
      }
      return intersection.adjacentEdgeIds.some((edgeId) => board.roads[edgeId]?.playerId === playerId);
    })
    .map((intersection) => intersection.id);
}

export function getLegalRoadEdgeIds(state: GameState, playerId: string, setupOriginIntersectionId?: string): string[] {
  const board = assertBoard(state);
  return Object.values(board.edges)
    .filter((edge) => {
      if (board.roads[edge.id]) {
        return false;
      }
      if (setupOriginIntersectionId) {
        return edge.intersectionIds.includes(setupOriginIntersectionId);
      }
      return edge.intersectionIds.some((intersectionId) => canConnectRoadThroughIntersection(board, edge.id, intersectionId, playerId));
    })
    .map((edge) => edge.id);
}

function canConnectRoadThroughIntersection(board: BoardState, edgeId: string, intersectionId: string, playerId: string): boolean {
  const building = board.buildings[intersectionId];
  if (building?.playerId === playerId) {
    return true;
  }
  if (building && building.playerId !== playerId) {
    return false;
  }
  return board.intersections[intersectionId].adjacentEdgeIds.some(
    (adjacentEdgeId) => adjacentEdgeId !== edgeId && board.roads[adjacentEdgeId]?.playerId === playerId
  );
}

export function getLegalCityIntersectionIds(state: GameState, playerId: string): string[] {
  const board = assertBoard(state);
  return Object.entries(board.buildings)
    .filter(([, building]) => building.playerId === playerId && building.type === 'settlement')
    .map(([intersectionId]) => intersectionId);
}

function buildStartingPlacementOrder(playerIdsInSeatOrder: string[], firstPlayerId: string): string[] {
  const firstIndex = playerIdsInSeatOrder.indexOf(firstPlayerId);
  const clockwise = [
    ...playerIdsInSeatOrder.slice(firstIndex),
    ...playerIdsInSeatOrder.slice(0, firstIndex)
  ];
  return [...clockwise, ...[...clockwise].reverse()];
}

function rollDice(rngState: number): { dice: [number, number]; nextRngState: number } {
  const first = nextRandomInt(rngState, 6);
  const second = nextRandomInt(first.nextState, 6);
  return {
    dice: [first.value + 1, second.value + 1],
    nextRngState: second.nextState
  };
}

function prepareGameStart(state: GameState): ResolveResult {
  if (state.status !== 'lobby') {
    fail('already_started', 'The game has already started.');
  }
  const seatedPlayerIds = getSeatedPlayerIds(state);
  if (seatedPlayerIds.length !== state.config.seatCount) {
    fail('missing_players', 'All seats must be filled before the game can start.');
  }
  if (state.config.setupMode === 'fixedTutorial' && state.config.seatCount !== 4) {
    fail('invalid_fixed_tutorial_player_count', 'The fixed tutorial setup requires 4 players.');
  }
  if (seatedPlayerIds.length < 3) {
    fail('not_enough_players', 'CATAN requires at least 3 players.');
  }
  if (seatedPlayerIds.some((playerId) => !state.players[playerId].ready)) {
    fail('players_not_ready', 'All players must be ready before starting.');
  }

  let nextRngState = state.rngState;
  const players = structuredClone(state.players) as Record<string, PlayerState>;
  let board: BoardState;
  let developmentDeck: DevelopmentCardType[];
  let startCorner = 0;

  if (state.config.setupMode === 'variable') {
    const variable = createVariableLayout(nextRngState);
    board = variable.board;
    developmentDeck = variable.developmentDeck;
    nextRngState = variable.nextRngState;
    startCorner = variable.numberStartCorner;
  } else {
    const fixed = createFixedTutorialBoard();
    board = fixed.board;
    developmentDeck = fixed.developmentDeck;
  }

  const firstPlayerRolls: SetupState['firstPlayerRolls'] = [];
  let contenders = [...seatedPlayerIds];
  let reroll = 0;
  let firstPlayerId = seatedPlayerIds[0];
  while (true) {
    const roundRolls: Array<{ playerId: string; total: number; roll: [number, number] }> = [];
    for (const playerId of contenders) {
      const roll = rollDice(nextRngState);
      nextRngState = roll.nextRngState;
      roundRolls.push({
        playerId,
        roll: roll.dice,
        total: roll.dice[0] + roll.dice[1]
      });
    }
    const highest = Math.max(...roundRolls.map((entry) => entry.total));
    const highestPlayers = roundRolls.filter((entry) => entry.total === highest);
    for (const entry of roundRolls) {
      firstPlayerRolls.push({
        playerId: entry.playerId,
        roll: entry.roll,
        total: entry.total,
        reroll
      });
    }
    if (highestPlayers.length === 1) {
      firstPlayerId = highestPlayers[0].playerId;
      break;
    }
    contenders = highestPlayers.map((entry) => entry.playerId);
    reroll += 1;
  }

  let setup: SetupState | null = null;
  let pendingPrompt: PendingPrompt = null;
  const turn: TurnState = {
    number: 1,
    activePlayerId: firstPlayerId,
    phase: state.config.setupMode === 'variable' ? 'setup' : 'preRoll',
    dice: null,
    rolledThisTurn: false,
    developmentCardPlayed: false
  };
  const bank = createResourceBank();

  if (state.config.setupMode === 'variable') {
    const placementOrder = buildStartingPlacementOrder(seatedPlayerIds, firstPlayerId);
    setup = {
      mode: 'variable',
      firstPlayerId,
      firstPlayerRolls,
      placementOrder,
      placementIndex: 0,
      pendingRoadOrigin: null
    };
    pendingPrompt = {
      type: 'setupSettlement',
      playerId: placementOrder[0],
      step: 0
    };
  } else {
    const tutorialPlacements = chooseTutorialPlacements(board, seatedPlayerIds);
    for (const placement of tutorialPlacements) {
      for (const intersectionId of placement.settlements) {
        board.buildings[intersectionId] = { playerId: placement.playerId, type: 'settlement' };
        players[placement.playerId].settlementsRemaining -= 1;
      }
      for (const edgeId of placement.roads) {
        board.roads[edgeId] = { playerId: placement.playerId };
        players[placement.playerId].roadsRemaining -= 1;
      }
    }
    for (const placement of tutorialPlacements) {
      const secondSettlement = placement.settlements[1];
      const gains = startingResourcesForIntersection(board, secondSettlement);
      players[placement.playerId].resources = addResourceCounts(players[placement.playerId].resources, gains);
      for (const resource of RESOURCE_TYPES) {
        bank[resource] -= gains[resource];
      }
    }
    setup = {
      mode: 'fixedTutorial',
      firstPlayerId,
      firstPlayerRolls,
      placementOrder: [],
      placementIndex: 0,
      pendingRoadOrigin: null
    };
  }

  const drafts: EventDraft[] = [
    {
      type: 'gamePrepared',
      message:
        state.config.setupMode === 'variable'
          ? `Started a variable-setup game. Number discs begin from corner ${startCorner + 1}.`
          : 'Started the fixed tutorial setup.',
      payload: {
        board,
        bank,
        developmentDeck,
        players,
        turn,
        setup,
        status: 'inProgress' as const,
        pendingPrompt
      }
    },
    {
      type: 'rngStateUpdated',
      message: 'Updated deterministic RNG state.',
      payload: {
        rngState: nextRngState
      }
    }
  ];
  return { events: drafts };
}

function chooseTutorialPlacements(board: BoardState, playerIds: string[]): Array<{ playerId: string; settlements: string[]; roads: string[] }> {
  const coastIntersections = Object.values(board.intersections)
    .filter((intersection) => intersection.onCoast)
    .sort((left, right) => {
      const leftAngle = Math.atan2(left.y, left.x);
      const rightAngle = Math.atan2(right.y, right.x);
      return leftAngle - rightAngle;
    })
    .map((intersection) => intersection.id);

  const pickA = coastIntersections[1];
  const pickB = coastIntersections[5];
  const pickC = coastIntersections[9];
  const pickD = coastIntersections[13];
  const pickE = coastIntersections[3];
  const pickF = coastIntersections[7];
  const pickG = coastIntersections[11];
  const pickH = coastIntersections[15];

  const chosen = [
    { playerId: playerIds[0], settlements: [pickA, pickE] },
    { playerId: playerIds[1], settlements: [pickB, pickF] },
    { playerId: playerIds[2], settlements: [pickC, pickG] },
    { playerId: playerIds[3], settlements: [pickD, pickH] }
  ];

  return chosen.map((placement) => ({
    playerId: placement.playerId,
    settlements: placement.settlements,
    roads: placement.settlements.map((intersectionId) => {
      const edgeId = board.intersections[intersectionId].adjacentEdgeIds.find((candidateEdgeId) => {
        const edge = board.edges[candidateEdgeId];
        return edge.onCoast;
      });
      if (!edgeId) {
        fail('tutorial_layout_error', 'Could not derive tutorial road placement.');
      }
      return edgeId;
    })
  }));
}

function startingResourcesForIntersection(board: BoardState, intersectionId: string): ResourceCounts {
  const counts = emptyResourceCounts();
  for (const hexId of board.intersections[intersectionId].adjacentHexIds) {
    const hex = board.hexes[hexId];
    const resource = RESOURCE_BY_TERRAIN[hex.terrain];
    if (resource) {
      counts[resource] += 1;
    }
  }
  return counts;
}

function getOpponentBlockingIntersection(board: BoardState, intersectionId: string, playerId: string): boolean {
  const building = board.buildings[intersectionId];
  return Boolean(building && building.playerId !== playerId);
}

export function calculateLongestRouteLength(state: GameState, playerId: string): number {
  const board = assertBoard(state);
  const ownedEdgeIds = Object.entries(board.roads)
    .filter(([, road]) => road.playerId === playerId)
    .map(([edgeId]) => edgeId);
  if (ownedEdgeIds.length === 0) {
    return 0;
  }

  const ownedEdgesByVertex = new Map<string, string[]>();
  for (const edgeId of ownedEdgeIds) {
    const edge = board.edges[edgeId];
    for (const vertexId of edge.intersectionIds) {
      const current = ownedEdgesByVertex.get(vertexId) ?? [];
      current.push(edgeId);
      ownedEdgesByVertex.set(vertexId, current);
    }
  }

  const dfsContinue = (vertexId: string, visited: Set<string>): number => {
    if (getOpponentBlockingIntersection(board, vertexId, playerId)) {
      return 0;
    }
    let best = 0;
    const edgesAtVertex = ownedEdgesByVertex.get(vertexId) ?? [];
    for (const edgeId of edgesAtVertex) {
      if (visited.has(edgeId)) {
        continue;
      }
      visited.add(edgeId);
      const edge = board.edges[edgeId];
      const nextVertex = edge.intersectionIds[0] === vertexId ? edge.intersectionIds[1] : edge.intersectionIds[0];
      best = Math.max(best, 1 + dfsContinue(nextVertex, visited));
      visited.delete(edgeId);
    }
    return best;
  };

  let longest = 0;
  for (const vertexId of ownedEdgesByVertex.keys()) {
    const visited = new Set<string>();
    longest = Math.max(longest, dfsContinue(vertexId, visited));
  }
  return longest;
}

export function computeAwards(state: GameState): AwardsState {
  const seatedPlayerIds = getSeatedPlayerIds(state);
  const routeLengths = new Map<string, number>();
  for (const playerId of seatedPlayerIds) {
    routeLengths.set(playerId, calculateLongestRouteLength(state, playerId));
  }

  let longestRouteHolderId = state.awards.longestRouteHolderId;
  let longestRouteLength = longestRouteHolderId ? routeLengths.get(longestRouteHolderId) ?? 0 : 0;
  const sortedByRoute = [...routeLengths.entries()].sort((left, right) => right[1] - left[1]);
  if (sortedByRoute[0]) {
    const [candidateId, candidateLength] = sortedByRoute[0];
    const secondLength = sortedByRoute[1]?.[1] ?? 0;
    if (longestRouteHolderId && (routeLengths.get(longestRouteHolderId) ?? 0) >= 5) {
      if (candidateId !== longestRouteHolderId && candidateLength > (routeLengths.get(longestRouteHolderId) ?? 0) && candidateLength >= 5) {
        longestRouteHolderId = candidateId;
      } else if ((routeLengths.get(longestRouteHolderId) ?? 0) < 5) {
        longestRouteHolderId = candidateLength >= 5 && candidateLength > secondLength ? candidateId : null;
      }
    } else if (candidateLength >= 5 && candidateLength > secondLength) {
      longestRouteHolderId = candidateId;
    } else {
      longestRouteHolderId = null;
    }
    longestRouteLength = longestRouteHolderId ? routeLengths.get(longestRouteHolderId) ?? 0 : 0;
  }

  let largestArmyHolderId = state.awards.largestArmyHolderId;
  let largestArmySize = largestArmyHolderId ? state.players[largestArmyHolderId].playedKnights : 0;
  for (const playerId of seatedPlayerIds) {
    const knights = state.players[playerId].playedKnights;
    if (knights < 3) {
      continue;
    }
    if (!largestArmyHolderId) {
      largestArmyHolderId = playerId;
      largestArmySize = knights;
      continue;
    }
    if (knights > largestArmySize) {
      largestArmyHolderId = playerId;
      largestArmySize = knights;
    }
  }

  return {
    longestRouteHolderId,
    longestRouteLength,
    largestArmyHolderId,
    largestArmySize
  };
}

function maybeAwardAndWin(state: GameState, actingPlayerId: string): EventDraft[] {
  const drafts: EventDraft[] = [];
  const awards = computeAwards(state);
  if (
    awards.longestRouteHolderId !== state.awards.longestRouteHolderId ||
    awards.longestRouteLength !== state.awards.longestRouteLength ||
    awards.largestArmyHolderId !== state.awards.largestArmyHolderId ||
    awards.largestArmySize !== state.awards.largestArmySize
  ) {
    drafts.push({
      type: 'awardsUpdated',
      message: 'Updated Longest Route and Largest Army.',
      payload: { awards }
    });
  }

  const stateAfterAwards = reduceDrafts(state, drafts);
  if (stateAfterAwards.turn.activePlayerId === actingPlayerId && getTrueScore(stateAfterAwards, actingPlayerId) >= 10) {
    const player = stateAfterAwards.players[actingPlayerId];
    const cards = player.developmentCards.map((card) =>
      card.type === 'victoryPoint'
        ? {
            ...card,
            revealed: true
          }
        : card
    );
    drafts.push({
      type: 'developmentCardsUpdated',
      message: `${player.name} revealed Victory Point cards to reach 10 points.`,
      payload: {
        playerId: actingPlayerId,
        cards
      }
    });
    drafts.push({
      type: 'winnerSet',
      message: `${player.name} wins the game.`,
      payload: {
        winnerId: actingPlayerId
      }
    });
  }

  return drafts;
}

function createResourcesChangedDraft(
  message: string,
  playerDeltas: Record<string, ResourceCounts>,
  bankDelta: Partial<ResourceCounts>
): EventDraft {
  return {
    type: 'resourcesChanged',
    message,
    payload: {
      playerDeltas,
      bankDelta: normalizeCounts(bankDelta)
    }
  };
}

function spendResourcesDraft(playerId: string, cost: Partial<ResourceCounts>, message: string): EventDraft {
  const playerDeltas = makePlayerDeltas();
  deltaForResources(playerDeltas, playerId, fromNegative(cost));
  return createResourcesChangedDraft(message, playerDeltas, cost);
}

function fromNegative(cost: Partial<ResourceCounts>): ResourceCounts {
  const delta = emptyResourceCounts();
  for (const resource of RESOURCE_TYPES) {
    delta[resource] = -(cost[resource] ?? 0);
  }
  return delta;
}

function getDrawnDevelopmentCard(state: GameState): { card: DevelopmentCardType; nextDeck: DevelopmentCardType[] } {
  if (state.developmentDeck.length === 0) {
    fail('dev_deck_empty', 'The development deck is empty.');
  }
  const [card, ...remaining] = state.developmentDeck;
  return { card, nextDeck: remaining };
}

export function getTradeRate(state: GameState, playerId: string, resource: ResourceType): 2 | 3 | 4 {
  const board = assertBoard(state);
  let rate: 2 | 3 | 4 = 4;
  for (const [intersectionId, building] of Object.entries(board.buildings)) {
    if (building.playerId !== playerId) {
      continue;
    }
    const portId = board.intersections[intersectionId].portId;
    if (!portId) {
      continue;
    }
    const port = board.ports[portId];
    if (port.resource === null) {
      rate = Math.min(rate, 3) as 2 | 3 | 4;
    } else if (port.resource === resource) {
      rate = Math.min(rate, 2) as 2 | 3 | 4;
    }
  }
  return rate;
}

function chooseRandomResourceFromPlayer(state: GameState, targetPlayerId: string): { resource: ResourceType; nextRngState: number } {
  const resources = listResources(state.players[targetPlayerId].resources);
  if (resources.length === 0) {
    fail('no_resources_to_steal', 'That player has no resources to steal.');
  }
  const draw = nextRandomInt(state.rngState, resources.length);
  return {
    resource: resources[draw.value],
    nextRngState: draw.nextState
  };
}

function currentPromptPlayerIds(prompt: PendingPrompt): string[] {
  if (!prompt) {
    return [];
  }
  switch (prompt.type) {
    case 'discard':
      return Object.keys(prompt.playersToDiscard);
    case 'setupSettlement':
    case 'setupRoad':
    case 'moveRobber':
    case 'robPlayer':
    case 'roadBuilding':
    case 'monopoly':
    case 'invention':
      return [prompt.playerId];
  }
}

function ensurePromptForPlayer(state: GameState, playerId: string, expected: Exclude<PendingPrompt, null>['type']): Exclude<PendingPrompt, null> {
  if (!state.pendingPrompt || state.pendingPrompt.type !== expected || !currentPromptPlayerIds(state.pendingPrompt).includes(playerId)) {
    fail('unexpected_prompt', 'That action is not expected right now.');
  }
  return state.pendingPrompt;
}

function ensureActionPhase(state: GameState): void {
  if (state.turn.phase !== 'action') {
    fail('not_action_phase', 'That action is only available during the Action Phase.');
  }
}

function ensurePreRollOrAction(state: GameState): void {
  if (!['preRoll', 'action'].includes(state.turn.phase)) {
    fail('invalid_turn_phase', 'That action is not available right now.');
  }
}

function getRobberHexId(board: BoardState): string {
  return Object.values(board.hexes).find((hex) => hex.hasRobber)?.id ?? '';
}

function resolveProduction(state: GameState, total: number): EventDraft[] {
  const board = assertBoard(state);
  const claims = new Map<ResourceType, Map<string, number>>();

  for (const hex of Object.values(board.hexes)) {
    if (hex.numberToken !== total || hex.hasRobber) {
      continue;
    }
    const resource = RESOURCE_BY_TERRAIN[hex.terrain];
    if (!resource) {
      continue;
    }
    if (!claims.has(resource)) {
      claims.set(resource, new Map());
    }
    const resourceClaims = claims.get(resource)!;
    for (const intersectionId of hex.intersectionIds) {
      const building = board.buildings[intersectionId];
      if (!building) {
        continue;
      }
      resourceClaims.set(
        building.playerId,
        (resourceClaims.get(building.playerId) ?? 0) + (building.type === 'city' ? 2 : 1)
      );
    }
  }

  const playerDeltas = makePlayerDeltas();
  const bankDelta = emptyResourceCounts();
  const messages: string[] = [];
  for (const [resource, resourceClaims] of claims.entries()) {
    const totalDemand = [...resourceClaims.values()].reduce((sum, value) => sum + value, 0);
    const bankCount = state.bank[resource];
    if (totalDemand <= bankCount) {
      for (const [playerId, amount] of resourceClaims.entries()) {
        deltaForResources(playerDeltas, playerId, { [resource]: amount } as Partial<ResourceCounts>);
        bankDelta[resource] -= amount;
        messages.push(`${state.players[playerId].name} gained ${amount} ${resource}.`);
      }
      continue;
    }
    if (resourceClaims.size === 1) {
      const [playerId, amount] = [...resourceClaims.entries()][0];
      const grant = Math.min(bankCount, amount);
      if (grant > 0) {
        deltaForResources(playerDeltas, playerId, { [resource]: grant } as Partial<ResourceCounts>);
        bankDelta[resource] -= grant;
        messages.push(`${state.players[playerId].name} took the remaining ${grant} ${resource}.`);
      }
      continue;
    }
    messages.push(`The bank could not fully satisfy ${resource}; nobody received it.`);
  }

  if (!Object.keys(playerDeltas).length) {
    return [];
  }

  return [
    createResourcesChangedDraft(messages.join(' '), playerDeltas, bankDelta)
  ];
}

function createDiscardPrompt(state: GameState): PendingPrompt | null {
  const playersToDiscard: Record<string, number> = {};
  for (const [playerId, player] of Object.entries(state.players)) {
    const handCount = resourceCountTotal(player.resources);
    if (handCount > 7) {
      playersToDiscard[playerId] = Math.floor(handCount / 2);
    }
  }
  if (!Object.keys(playersToDiscard).length) {
    return {
      type: 'moveRobber',
      playerId: state.turn.activePlayerId!,
      source: 'rolledSeven'
    };
  }
  return {
    type: 'discard',
    playersToDiscard
  };
}

function resolveRollDice(state: GameState, playerId: string): ResolveResult {
  assertActivePlayer(state, playerId);
  if (state.turn.rolledThisTurn) {
    fail('already_rolled', 'You have already rolled this turn.');
  }
  assertNoBlockingPrompt(state);
  assertNoPendingTrade(state);
  if (state.turn.phase !== 'preRoll') {
    fail('not_pre_roll', 'You may only roll during the Production Phase.');
  }

  const roll = rollDice(state.rngState);
  const total = roll.dice[0] + roll.dice[1];
  const drafts: EventDraft[] = [
    {
      type: 'turnUpdated',
      message: `${state.players[playerId].name} rolled ${roll.dice[0]} + ${roll.dice[1]} = ${total}.`,
      payload: {
        turn: {
          dice: roll.dice,
          rolledThisTurn: true,
          phase: 'action'
        }
      }
    }
  ];

  if (total === 7) {
    drafts.push({
      type: 'promptSet',
      message: 'A 7 was rolled. Resolve discards, then move the robber.',
      payload: {
        prompt: createDiscardPrompt(state)
      }
    });
  } else {
    drafts.push(...resolveProduction(state, total));
  }

  drafts.push({
    type: 'rngStateUpdated',
    message: 'Updated deterministic RNG state.',
    payload: {
      rngState: roll.nextRngState
    }
  });

  return { events: drafts };
}

function validateDiscard(state: GameState, playerId: string, cards: ResourceCounts): void {
  const prompt = ensurePromptForPlayer(state, playerId, 'discard') as Extract<PendingPrompt, { type: 'discard' }>;
  const player = state.players[playerId];
  const amountRequired = prompt.playersToDiscard[playerId];
  if (resourceCountTotal(cards) !== amountRequired) {
    fail('invalid_discard_count', `You must discard exactly ${amountRequired} cards.`);
  }
  if (!canAfford(player.resources, cards)) {
    fail('invalid_discard_cards', 'You do not have those cards to discard.');
  }
}

function resolveDiscard(state: GameState, playerId: string, cards: ResourceCounts): ResolveResult {
  validateDiscard(state, playerId, cards);
  const prompt = state.pendingPrompt as Extract<PendingPrompt, { type: 'discard' }>;
  const drafts: EventDraft[] = [
    createResourcesChangedDraft(`${state.players[playerId].name} discarded cards after a 7.`, {
      [playerId]: fromNegative(cards)
    }, cards),
    {
      type: 'promptSet',
      message: 'Updated discard requirements.',
      payload: {
        prompt: (() => {
          const remaining = { ...prompt.playersToDiscard };
          delete remaining[playerId];
          if (!Object.keys(remaining).length) {
            return {
              type: 'moveRobber',
              playerId: state.turn.activePlayerId!,
              source: 'rolledSeven'
            } as PendingPrompt;
          }
          return {
            type: 'discard',
            playersToDiscard: remaining
          } as PendingPrompt;
        })()
      }
    }
  ];
  return { events: drafts };
}

function resolveMoveRobber(state: GameState, playerId: string, hexId: string): ResolveResult {
  const prompt = ensurePromptForPlayer(state, playerId, 'moveRobber') as Extract<PendingPrompt, { type: 'moveRobber' }>;
  const board = assertBoard(state);
  const currentRobberHexId = getRobberHexId(board);
  if (!board.hexes[hexId]) {
    fail('invalid_hex', 'Choose a valid hex.');
  }
  if (hexId === currentRobberHexId) {
    fail('same_robber_hex', 'The robber must move to a new hex.');
  }
  const candidatePlayerIds = [...new Set(board.hexes[hexId].intersectionIds
    .map((intersectionId) => board.buildings[intersectionId]?.playerId)
    .filter((candidateId): candidateId is string => Boolean(candidateId && candidateId !== playerId && resourceCountTotal(state.players[candidateId].resources) > 0)))];

  const nextPrompt: PendingPrompt = candidatePlayerIds.length
    ? {
        type: 'robPlayer',
        playerId,
        source: prompt.source,
        hexId,
        candidatePlayerIds
      }
    : null;

  return {
    events: [
      {
        type: 'robberMoved',
        message: `${state.players[playerId].name} moved the robber.`,
        payload: { hexId }
      },
      {
        type: 'promptSet',
        message: candidatePlayerIds.length ? 'Choose a player to rob.' : 'No player could be robbed on that hex.',
        payload: { prompt: nextPrompt }
      }
    ]
  };
}

function resolveRobPlayer(state: GameState, playerId: string, targetPlayerId: string): ResolveResult {
  const prompt = ensurePromptForPlayer(state, playerId, 'robPlayer') as Extract<PendingPrompt, { type: 'robPlayer' }>;
  if (!prompt.candidatePlayerIds.includes(targetPlayerId)) {
    fail('invalid_rob_target', 'That player cannot be robbed from the current hex.');
  }
  const chosen = chooseRandomResourceFromPlayer(state, targetPlayerId);
  const playerDeltas = makePlayerDeltas();
  deltaForResources(playerDeltas, targetPlayerId, { [chosen.resource]: -1 } as Partial<ResourceCounts>);
  deltaForResources(playerDeltas, playerId, { [chosen.resource]: 1 } as Partial<ResourceCounts>);
  return {
    events: [
      createResourcesChangedDraft(
        `${state.players[playerId].name} stole 1 ${chosen.resource} from ${state.players[targetPlayerId].name}.`,
        playerDeltas,
        emptyResourceCounts()
      ),
      {
        type: 'promptSet',
        message: 'Robber action finished.',
        payload: { prompt: null }
      },
      {
        type: 'rngStateUpdated',
        message: 'Updated deterministic RNG state.',
        payload: {
          rngState: chosen.nextRngState
        }
      }
    ]
  };
}

function resolveBuildRoad(state: GameState, playerId: string, edgeId: string): ResolveResult {
  const board = assertBoard(state);
  const prompt = state.pendingPrompt;
  const player = prompt?.type === 'setupRoad' ? assertSeatedPlayer(state, playerId) : assertActivePlayer(state, playerId);
  let freeBuild = false;
  let setupMode = false;
  let setupOrigin: string | undefined;

  if (prompt?.type === 'setupRoad') {
    if (prompt.playerId !== playerId) {
      fail('not_your_setup_prompt', 'It is not your setup road placement.');
    }
    setupMode = true;
    freeBuild = true;
    setupOrigin = prompt.originIntersectionId;
  } else if (prompt?.type === 'roadBuilding') {
    if (prompt.playerId !== playerId) {
      fail('not_your_road_building', 'It is not your Road Building prompt.');
    }
    freeBuild = true;
  } else {
    assertNoBlockingPrompt(state);
    assertNoPendingTrade(state);
    ensureActionPhase(state);
  }

  if (!board.edges[edgeId]) {
    fail('invalid_edge', 'Choose a valid edge.');
  }
  if (player.roadsRemaining <= 0) {
    fail('no_roads_remaining', 'You have no roads left to place.');
  }
  if (!getLegalRoadEdgeIds(state, playerId, setupOrigin).includes(edgeId)) {
    fail('illegal_road', 'That road placement is not connected legally.');
  }
  if (!freeBuild && !canAfford(player.resources, BUILD_COSTS.road)) {
    fail('cannot_afford_road', 'You need 1 wood and 1 brick to build a road.');
  }

  const drafts: EventDraft[] = [];
  if (!freeBuild) {
    drafts.push(spendResourcesDraft(playerId, BUILD_COSTS.road, `${player.name} paid to build a road.`));
  }
  drafts.push({
    type: 'roadPlaced',
    message: `${player.name} built a road.`,
    payload: {
      edgeId,
      playerId
    }
  });

  if (setupMode) {
    const nextState = reduceDrafts(state, drafts);
    const setup = nextState.setup!;
    const nextPlacementIndex = setup.placementIndex + 1;
    const isSecondRoundPlacement = setup.placementIndex >= getSeatedPlayerIds(state).length;
    if (isSecondRoundPlacement) {
      const gains = startingResourcesForIntersection(nextState.board!, setup.pendingRoadOrigin!);
      drafts.push(createResourcesChangedDraft(`${player.name} collected starting resources.`, {
        [playerId]: gains
      }, fromNegative(gains)));
    }
    if (nextPlacementIndex >= setup.placementOrder.length) {
      drafts.push({
        type: 'setupUpdated',
        message: 'Finished setup placements.',
        payload: {
          setup: {
            ...setup,
            placementIndex: nextPlacementIndex,
            pendingRoadOrigin: null
          }
        }
      });
      drafts.push({
        type: 'promptSet',
        message: 'Setup is complete. The first player begins.',
        payload: { prompt: null }
      });
      drafts.push({
        type: 'turnUpdated',
        message: 'The first turn begins.',
        payload: {
          turn: {
            phase: 'preRoll',
            activePlayerId: setup.firstPlayerId
          }
        }
      });
    } else {
      drafts.push({
        type: 'setupUpdated',
        message: 'Advanced setup placement order.',
        payload: {
          setup: {
            ...setup,
            placementIndex: nextPlacementIndex,
            pendingRoadOrigin: null
          }
        }
      });
      drafts.push({
        type: 'promptSet',
        message: `Next setup placement for ${state.players[setup.placementOrder[nextPlacementIndex]].name}.`,
        payload: {
          prompt: {
            type: 'setupSettlement',
            playerId: setup.placementOrder[nextPlacementIndex],
            step: nextPlacementIndex
          } satisfies PendingPrompt
        }
      });
    }
  } else if (prompt?.type === 'roadBuilding') {
    if (prompt.remaining - 1 > 0 && getLegalRoadEdgeIds(reduceDrafts(state, drafts), playerId).length > 0 && reduceDrafts(state, drafts).players[playerId].roadsRemaining > 0) {
      drafts.push({
        type: 'promptSet',
        message: `${player.name} may place another free road.`,
        payload: {
          prompt: {
            type: 'roadBuilding',
            playerId,
            remaining: prompt.remaining - 1
          }
        }
      });
    } else {
      drafts.push({
        type: 'promptSet',
        message: 'Road Building finished.',
        payload: { prompt: null }
      });
    }
  }

  const afterDrafts = reduceDrafts(state, drafts);
  drafts.push(...maybeAwardAndWin(afterDrafts, playerId));
  return { events: drafts };
}

function resolveBuildSettlement(state: GameState, playerId: string, intersectionId: string): ResolveResult {
  const player = state.pendingPrompt?.type === 'setupSettlement' ? assertSeatedPlayer(state, playerId) : assertActivePlayer(state, playerId);
  const board = assertBoard(state);
  const setupPrompt = state.pendingPrompt?.type === 'setupSettlement' ? state.pendingPrompt : null;
  const initialPlacement = Boolean(setupPrompt);
  if (setupPrompt && setupPrompt.playerId !== playerId) {
    fail('not_your_setup_prompt', 'It is not your setup settlement placement.');
  }
  if (!board.intersections[intersectionId]) {
    fail('invalid_intersection', 'Choose a valid intersection.');
  }
  if (player.settlementsRemaining <= 0) {
    fail('no_settlements_remaining', 'You have no settlements left to place.');
  }
  if (!getLegalSettlementIntersectionIds(state, playerId, initialPlacement).includes(intersectionId)) {
    fail('illegal_settlement', 'That settlement does not satisfy the distance or connection rules.');
  }
  if (!initialPlacement) {
    assertNoBlockingPrompt(state);
    assertNoPendingTrade(state);
    ensureActionPhase(state);
    if (!canAfford(player.resources, BUILD_COSTS.settlement)) {
      fail('cannot_afford_settlement', 'You need wood, brick, wool, and wheat to build a settlement.');
    }
  }

  const drafts: EventDraft[] = [];
  if (!initialPlacement) {
    drafts.push(spendResourcesDraft(playerId, BUILD_COSTS.settlement, `${player.name} paid to build a settlement.`));
  }
  drafts.push({
    type: 'buildingPlaced',
    message: `${player.name} placed a settlement.`,
    payload: {
      intersectionId,
      playerId,
      buildingType: 'settlement'
    }
  });

  if (initialPlacement) {
    const setup = state.setup!;
    drafts.push({
      type: 'setupUpdated',
      message: 'Waiting for the matching setup road placement.',
      payload: {
        setup: {
          ...setup,
          pendingRoadOrigin: intersectionId
        }
      }
    });
    drafts.push({
      type: 'promptSet',
      message: `${player.name} must place an adjacent road.`,
      payload: {
        prompt: {
          type: 'setupRoad',
          playerId,
          originIntersectionId: intersectionId,
          step: setup.placementIndex
        }
      }
    });
  }

  const afterDrafts = reduceDrafts(state, drafts);
  drafts.push(...maybeAwardAndWin(afterDrafts, playerId));
  return { events: drafts };
}

function resolveBuildCity(state: GameState, playerId: string, intersectionId: string): ResolveResult {
  const player = assertActivePlayer(state, playerId);
  const board = assertBoard(state);
  assertNoBlockingPrompt(state);
  assertNoPendingTrade(state);
  ensureActionPhase(state);
  if (player.citiesRemaining <= 0) {
    fail('no_cities_remaining', 'You have no cities left to place.');
  }
  const building = board.buildings[intersectionId];
  if (!building || building.playerId !== playerId || building.type !== 'settlement') {
    fail('invalid_city_target', 'You may only upgrade one of your own settlements.');
  }
  if (!canAfford(player.resources, BUILD_COSTS.city)) {
    fail('cannot_afford_city', 'You need 3 ore and 2 wheat to build a city.');
  }
  const drafts: EventDraft[] = [
    spendResourcesDraft(playerId, BUILD_COSTS.city, `${player.name} paid to build a city.`),
    {
      type: 'buildingPlaced',
      message: `${player.name} upgraded a settlement to a city.`,
      payload: {
        intersectionId,
        playerId,
        buildingType: 'city'
      }
    }
  ];
  const afterDrafts = reduceDrafts(state, drafts);
  drafts.push(...maybeAwardAndWin(afterDrafts, playerId));
  return { events: drafts };
}

function resolveBuyDevelopmentCard(state: GameState, playerId: string): ResolveResult {
  const player = assertActivePlayer(state, playerId);
  assertNoBlockingPrompt(state);
  assertNoPendingTrade(state);
  ensureActionPhase(state);
  if (!canAfford(player.resources, BUILD_COSTS.development)) {
    fail('cannot_afford_development', 'You need ore, wool, and wheat to buy a development card.');
  }
  const drawn = getDrawnDevelopmentCard(state);
  const card: DevelopmentCardInstance = {
    id: `dev_${state.turn.number}_${player.developmentCards.length + 1}_${drawn.card}`,
    type: drawn.card,
    acquiredTurn: state.turn.number,
    revealed: false,
    played: false
  };
  const drafts: EventDraft[] = [
    spendResourcesDraft(playerId, BUILD_COSTS.development, `${player.name} bought a development card.`),
    {
      type: 'developmentCardBought',
      message: `${player.name} bought a development card.`,
      payload: {
        playerId,
        card,
        nextDeck: drawn.nextDeck
      }
    }
  ];
  const afterDrafts = reduceDrafts(state, drafts);
  drafts.push(...maybeAwardAndWin(afterDrafts, playerId));
  return { events: drafts };
}

function resolvePlayDevelopmentCard(state: GameState, playerId: string, cardId: string): ResolveResult {
  const player = assertActivePlayer(state, playerId);
  assertNoBlockingPrompt(state, ['moveRobber', 'roadBuilding', 'monopoly', 'invention']);
  assertNoPendingTrade(state);
  ensurePreRollOrAction(state);
  if (state.turn.developmentCardPlayed) {
    fail('dev_card_already_played', 'You may only play one development card per turn.');
  }
  const card = player.developmentCards.find((entry) => entry.id === cardId);
  if (!card) {
    fail('missing_dev_card', 'That development card is not in your hand.');
  }
  if (card.played) {
    fail('card_already_used', 'That card has already been used.');
  }
  if (card.type !== 'victoryPoint' && card.acquiredTurn === state.turn.number) {
    fail('new_dev_card_timing', 'Newly bought development cards cannot be played this turn.');
  }
  if (card.type === 'victoryPoint') {
    fail('victory_points_hidden', 'Victory Point cards are revealed automatically when they win the game.');
  }

  const nextCards = player.developmentCards.map((entry) =>
    entry.id === cardId
      ? {
          ...entry,
          played: true,
          revealed: true
        }
      : entry
  );

  const drafts: EventDraft[] = [
    {
      type: 'developmentCardsUpdated',
      message: `${player.name} played a ${card.type} card.`,
      payload: {
        playerId,
        cards: nextCards,
        discardedCardType: card.type
      }
    },
    {
      type: 'turnUpdated',
      message: 'Marked a development card as played this turn.',
      payload: {
        turn: {
          developmentCardPlayed: true
        }
      }
    }
  ];

  if (card.type === 'knight') {
    drafts.push({
      type: 'knightsUpdated',
      message: `${player.name} increased their army.`,
      payload: {
        playerId,
        playedKnights: player.playedKnights + 1
      }
    });
    drafts.push({
      type: 'promptSet',
      message: 'Move the robber to resolve the Knight card.',
      payload: {
        prompt: {
          type: 'moveRobber',
          playerId,
          source: 'knight'
        }
      }
    });
  } else if (card.type === 'roadBuilding') {
    const legalRoads = getLegalRoadEdgeIds(state, playerId);
    drafts.push({
      type: 'promptSet',
      message: legalRoads.length ? 'Place up to 2 free roads.' : 'No legal roads are available for Road Building.',
      payload: {
        prompt: legalRoads.length
          ? ({
              type: 'roadBuilding',
              playerId,
              remaining: Math.min(2, player.roadsRemaining)
            } satisfies PendingPrompt)
          : null
      }
    });
  } else if (card.type === 'monopoly') {
    drafts.push({
      type: 'promptSet',
      message: 'Choose a resource type for Monopoly.',
      payload: {
        prompt: {
          type: 'monopoly',
          playerId
        }
      }
    });
  } else if (card.type === 'invention') {
    drafts.push({
      type: 'promptSet',
      message: 'Choose 2 resources to take from the bank.',
      payload: {
        prompt: {
          type: 'invention',
          playerId,
          remaining: 2
        }
      }
    });
  }

  const afterDrafts = reduceDrafts(state, drafts);
  drafts.push(...maybeAwardAndWin(afterDrafts, playerId));
  return { events: drafts };
}

function resolveChooseMonopoly(state: GameState, playerId: string, resource: ResourceType): ResolveResult {
  ensurePromptForPlayer(state, playerId, 'monopoly');
  const playerDeltas = makePlayerDeltas();
  let totalTaken = 0;
  for (const otherPlayerId of Object.keys(state.players)) {
    if (otherPlayerId === playerId) {
      continue;
    }
    const amount = state.players[otherPlayerId].resources[resource];
    if (amount > 0) {
      deltaForResources(playerDeltas, otherPlayerId, { [resource]: -amount } as Partial<ResourceCounts>);
      deltaForResources(playerDeltas, playerId, { [resource]: amount } as Partial<ResourceCounts>);
      totalTaken += amount;
    }
  }
  return {
    events: [
      createResourcesChangedDraft(`${state.players[playerId].name} used Monopoly for ${resource} and took ${totalTaken}.`, playerDeltas, emptyResourceCounts()),
      {
        type: 'promptSet',
        message: 'Monopoly finished.',
        payload: {
          prompt: null
        }
      }
    ]
  };
}

function resolveChooseInvention(state: GameState, playerId: string, resources: [ResourceType, ResourceType]): ResolveResult {
  ensurePromptForPlayer(state, playerId, 'invention');
  const bank = state.bank;
  for (const resource of resources) {
    if (bank[resource] <= 0) {
      fail('bank_resource_empty', `The bank has no ${resource} remaining.`);
    }
  }
  return {
    events: [
      createResourcesChangedDraft(`${state.players[playerId].name} used Invention.`, {
        [playerId]: fromResourceEntries([
          [resources[0], 1],
          [resources[1], 1]
        ])
      }, fromNegative(fromResourceEntries([
        [resources[0], 1],
        [resources[1], 1]
      ]))),
      {
        type: 'promptSet',
        message: 'Invention finished.',
        payload: {
          prompt: null
        }
      }
    ]
  };
}

function resolveBankTrade(state: GameState, playerId: string, give: ResourceType, receive: ResourceType, rate: number): ResolveResult {
  const player = assertActivePlayer(state, playerId);
  assertNoBlockingPrompt(state);
  assertNoPendingTrade(state);
  ensureActionPhase(state);
  if (give === receive) {
    fail('invalid_bank_trade', 'You must trade different resource types.');
  }
  const allowedRate = getTradeRate(state, playerId, give);
  if (rate !== allowedRate) {
    fail('invalid_bank_rate', `That trade requires ${allowedRate}:1 for ${give}.`);
  }
  if (player.resources[give] < rate) {
    fail('not_enough_resources', `You need ${rate} ${give} to complete that trade.`);
  }
  if (state.bank[receive] <= 0) {
    fail('bank_resource_empty', `The bank has no ${receive} remaining.`);
  }

  return {
    events: [
      createResourcesChangedDraft(`${player.name} traded ${rate} ${give} for 1 ${receive}.`, {
        [playerId]: fromResourceEntries([
          [give, -rate],
          [receive, 1]
        ] as Array<[ResourceType, number]>)
      }, fromResourceEntries([
        [give, rate],
        [receive, -1]
      ]))
    ]
  };
}

function validateTradeCounts(counts: ResourceCounts): boolean {
  return resourceCountTotal(counts) > 0;
}

function resolveOfferTrade(state: GameState, playerId: string, responderId: string | null, offered: ResourceCounts, requested: ResourceCounts): ResolveResult {
  const player = assertActivePlayer(state, playerId);
  assertNoBlockingPrompt(state);
  assertNoPendingTrade(state);
  ensureActionPhase(state);
  if (!validateTradeCounts(offered) || !validateTradeCounts(requested)) {
    fail('invalid_trade_offer', 'Both sides of a trade must include at least one card.');
  }
  if (sameResourceTrade(offered, requested)) {
    fail('invalid_trade_offer', 'A trade cannot offer and request the same resource type.');
  }
  if (!canAfford(player.resources, offered)) {
    fail('invalid_trade_offer', 'You do not hold the resources you are offering.');
  }
  if (responderId && responderId === playerId) {
    fail('invalid_trade_offer', 'You cannot target yourself.');
  }
  const participants = responderId ? [playerId, responderId] : getSeatedPlayerIds(state).filter((id) => id !== playerId);
  const offer: TradeOffer = {
    id: `trade_${state.version + 1}`,
    proposerId: playerId,
    responderId,
    offered,
    requested,
    status: 'open',
    counterOf: null
  };
  return {
    events: [
      {
        type: 'tradeUpdated',
        message: `${player.name} opened a trade offer.`,
        payload: {
          trade: {
            offer,
            participants
          }
        }
      }
    ]
  };
}

function resolveTradeResponse(
  state: GameState,
  playerId: string,
  offerId: string,
  response: 'accept' | 'reject' | 'counter',
  offered?: ResourceCounts,
  requested?: ResourceCounts
): ResolveResult {
  const trade = state.pendingTrade;
  if (!trade || trade.offer.id !== offerId) {
    fail('missing_trade', 'That trade offer is no longer available.');
  }
  if (!trade.participants.includes(playerId) && trade.offer.proposerId !== playerId) {
    fail('not_trade_participant', 'You are not part of this trade.');
  }
  if (response === 'reject') {
    if (trade.offer.responderId && trade.offer.responderId !== playerId && trade.offer.proposerId !== playerId) {
      fail('invalid_trade_response', 'Only the targeted player may reject this offer.');
    }
    return {
      events: [
        {
          type: 'tradeUpdated',
          message: `${state.players[playerId].name} rejected the trade.`,
          payload: {
            trade: null
          }
        }
      ]
    };
  }
  if (response === 'accept') {
    const responderId = playerId === trade.offer.proposerId ? trade.offer.responderId : playerId;
    if (!responderId) {
      fail('ambiguous_trade_accept', 'A public trade must be accepted by one non-active player.');
    }
    const proposer = state.players[trade.offer.proposerId];
    const responder = state.players[responderId];
    if (!canAfford(proposer.resources, trade.offer.offered)) {
      fail('trade_offer_changed', 'The offering player no longer has the offered resources.');
    }
    if (!canAfford(responder.resources, trade.offer.requested)) {
      fail('trade_offer_changed', 'The accepting player no longer has the requested resources.');
    }
    const playerDeltas = makePlayerDeltas();
    deltaForResources(playerDeltas, proposer.id, subtractResourceCounts(trade.offer.requested, trade.offer.offered));
    deltaForResources(playerDeltas, responder.id, subtractResourceCounts(trade.offer.offered, trade.offer.requested));
    return {
      events: [
        createResourcesChangedDraft(`${proposer.name} traded with ${responder.name}.`, playerDeltas, emptyResourceCounts()),
        {
          type: 'tradeUpdated',
          message: 'Trade resolved.',
          payload: {
            trade: null
          }
        }
      ]
    };
  }

  if (!offered || !requested) {
    fail('missing_trade_counter', 'A counteroffer must include offered and requested cards.');
  }
  if (!validateTradeCounts(offered) || !validateTradeCounts(requested) || sameResourceTrade(offered, requested)) {
    fail('invalid_trade_counter', 'The counteroffer is invalid.');
  }
  if (!canAfford(state.players[playerId].resources, offered)) {
    fail('invalid_trade_counter', 'You do not have the cards you are offering.');
  }
  const counter: TradeOffer = {
    id: `trade_${state.version + 1}_counter`,
    proposerId: playerId,
    responderId: trade.offer.proposerId,
    offered,
    requested,
    status: 'countered',
    counterOf: trade.offer.id
  };
  return {
    events: [
      {
        type: 'tradeUpdated',
        message: `${state.players[playerId].name} proposed a counteroffer.`,
        payload: {
          trade: {
            offer: counter,
            participants: [playerId, trade.offer.proposerId]
          }
        }
      }
    ]
  };
}

function resolveCancelTrade(state: GameState, playerId: string): ResolveResult {
  const trade = state.pendingTrade;
  if (!trade) {
    fail('missing_trade', 'There is no open trade to cancel.');
  }
  if (trade.offer.proposerId !== playerId) {
    fail('cannot_cancel_trade', 'Only the current proposer may cancel this trade.');
  }
  return {
    events: [
      {
        type: 'tradeUpdated',
        message: `${state.players[playerId].name} cancelled the trade.`,
        payload: {
          trade: null
        }
      }
    ]
  };
}

function resolveEndTurn(state: GameState, playerId: string): ResolveResult {
  assertActivePlayer(state, playerId);
  assertNoBlockingPrompt(state);
  assertNoPendingTrade(state);
  ensureActionPhase(state);
  const seatedPlayerIds = getSeatedPlayerIds(state);
  const currentIndex = seatedPlayerIds.indexOf(playerId);
  const nextPlayerId = seatedPlayerIds[(currentIndex + 1) % seatedPlayerIds.length];
  return {
    events: [
      {
        type: 'turnUpdated',
        message: `${state.players[playerId].name} ended the turn.`,
        payload: {
          turn: {
            number: state.turn.number + 1,
            activePlayerId: nextPlayerId,
            phase: 'preRoll',
            dice: null,
            rolledThisTurn: false,
            developmentCardPlayed: false
          }
        }
      },
      {
        type: 'promptSet',
        message: 'The next turn begins.',
        payload: {
          prompt: null
        }
      }
    ]
  };
}

function resolveDeclareVictory(state: GameState, playerId: string): ResolveResult {
  assertActivePlayer(state, playerId);
  if (getTrueScore(state, playerId) < 10) {
    fail('insufficient_points', 'You have not reached 10 points yet.');
  }
  const cards = state.players[playerId].developmentCards.map((card) =>
    card.type === 'victoryPoint'
      ? {
          ...card,
          revealed: true
        }
      : card
  );
  return {
    events: [
      {
        type: 'developmentCardsUpdated',
        message: `${state.players[playerId].name} revealed Victory Point cards.`,
        payload: {
          playerId,
          cards
        }
      },
      {
        type: 'winnerSet',
        message: `${state.players[playerId].name} wins the game.`,
        payload: {
          winnerId: playerId
        }
      }
    ]
  };
}

export function resolveIntent(state: GameState, playerId: string, intent: PlayerIntent): ResolveResult {
  switch (intent.type) {
    case 'claimSeat': {
      const player = assertPlayerExists(state, playerId);
      if (state.status !== 'lobby') {
        fail('game_already_started', 'Seats can only be claimed in the lobby.');
      }
      if (!getAllowedSeatColors(state).includes(intent.seatColor)) {
        fail('seat_unavailable', 'That seat is unavailable for this room.');
      }
      const occupant = getPlayerBySeatColor(state, intent.seatColor);
      if (occupant && occupant.id !== playerId) {
        fail('seat_taken', 'That seat is already claimed.');
      }
      if (player.seatColor === intent.seatColor) {
        return { events: [] };
      }
      return {
        events: [
          {
            type: 'seatClaimed',
            message: `${player.name} claimed the ${intent.seatColor} seat.`,
            payload: {
              playerId,
              seatColor: intent.seatColor
            }
          }
        ]
      };
    }
    case 'releaseSeat':
      assertSeatedPlayer(state, playerId);
      if (state.status !== 'lobby') {
        fail('game_already_started', 'Seats can only be released in the lobby.');
      }
      return {
        events: [
          {
            type: 'seatReleased',
            message: `${state.players[playerId].name} released their seat.`,
            payload: { playerId }
          }
        ]
      };
    case 'setReady':
      assertSeatedPlayer(state, playerId);
      if (state.status !== 'lobby') {
        fail('game_already_started', 'Ready state can only change in the lobby.');
      }
      return {
        events: [
          {
            type: 'playerReadySet',
            message: `${state.players[playerId].name} is ${intent.ready ? 'ready' : 'not ready'}.`,
            payload: {
              playerId,
              ready: intent.ready
            }
          }
        ]
      };
    case 'startGame':
      assertSeatedPlayer(state, playerId);
      return prepareGameStart(state);
    case 'rollDice':
      return resolveRollDice(state, playerId);
    case 'submitDiscard':
      return resolveDiscard(state, playerId, intent.cards);
    case 'moveRobber':
      return resolveMoveRobber(state, playerId, intent.hexId);
    case 'robPlayer':
      return resolveRobPlayer(state, playerId, intent.targetPlayerId);
    case 'buildRoad':
      return resolveBuildRoad(state, playerId, intent.edgeId);
    case 'buildSettlement':
      return resolveBuildSettlement(state, playerId, intent.intersectionId);
    case 'buildCity':
      return resolveBuildCity(state, playerId, intent.intersectionId);
    case 'buyDevelopmentCard':
      return resolveBuyDevelopmentCard(state, playerId);
    case 'playDevelopmentCard':
      return resolvePlayDevelopmentCard(state, playerId, intent.cardId);
    case 'chooseMonopoly':
      return resolveChooseMonopoly(state, playerId, intent.resource);
    case 'chooseInvention':
      return resolveChooseInvention(state, playerId, intent.resources);
    case 'bankTrade':
      return resolveBankTrade(state, playerId, intent.give, intent.receive, intent.rate);
    case 'offerTrade':
      return resolveOfferTrade(state, playerId, intent.responderId, intent.offered, intent.requested);
    case 'respondTrade':
      return resolveTradeResponse(state, playerId, intent.offerId, intent.response, intent.offered, intent.requested);
    case 'cancelTrade':
      return resolveCancelTrade(state, playerId);
    case 'endTurn':
      return resolveEndTurn(state, playerId);
    case 'declareVictory':
      return resolveDeclareVictory(state, playerId);
    default:
      fail('unsupported_intent', 'That action is not implemented.');
  }
}

export function toRuleError(error: unknown): RuleError {
  if (error instanceof EngineRuleError) {
    return {
      code: error.code,
      message: error.message
    };
  }
  return {
    code: 'unexpected_error',
    message: error instanceof Error ? error.message : 'Unexpected error.'
  };
}
