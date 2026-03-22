import {
  applyEvent,
  calculateLongestRouteLength,
  computeAwards,
  createFixedTutorialBoard,
  createInitialGameState,
  createPlayerJoinedDraft,
  createResourceBank,
  getLegalRoadEdgeIds,
  getLegalCityIntersectionIds,
  getLegalSettlementIntersectionIds,
  materializeEventDrafts,
  nextRandomInt,
  resolveIntent,
  toRuleError,
  type BoardState,
  type GameState,
  type PlayerIntent,
  type ResourceCounts,
  type ResourceType,
  type RoomConfig
} from './index.js';
import { describe, expect, test } from 'vitest';

function createConfig(overrides: Partial<RoomConfig> = {}): RoomConfig {
  return {
    roomId: 'room-test',
    publicBaseUrl: 'http://localhost:3000',
    seatCount: 4,
    setupMode: 'fixedTutorial',
    seed: 'seed',
    ...overrides
  };
}

function joinPlayers(state: GameState, names: string[]): { state: GameState; ids: string[] } {
  let current = state;
  const ids: string[] = [];
  for (const name of names) {
    const playerId = `player-${name.toLowerCase()}`;
    ids.push(playerId);
    const events = materializeEventDrafts(current.roomId, current.version, [
      createPlayerJoinedDraft({ id: playerId, name })
    ]);
    current = events.reduce((accumulator, event) => applyEvent(accumulator, event), current);
  }
  return { state: current, ids };
}

function applyIntent(state: GameState, playerId: string, intent: PlayerIntent): GameState {
  const resolved = resolveIntent(state, playerId, intent);
  const events = materializeEventDrafts(state.roomId, state.version, resolved.events, 0);
  return events.reduce((accumulator, event) => applyEvent(accumulator, event), state);
}

function expectRuleError(state: GameState, playerId: string, intent: PlayerIntent): string {
  try {
    resolveIntent(state, playerId, intent);
    throw new Error('Expected a rule error.');
  } catch (error) {
    return toRuleError(error).code;
  }
}

function createLobbyState(seatCount: 3 | 4, setupMode: 'variable' | 'fixedTutorial', names: string[]): { state: GameState; ids: string[] } {
  const initial = createInitialGameState(createConfig({ seatCount, setupMode }));
  let { state, ids } = joinPlayers(initial, names);
  const seatColors = seatCount === 3 ? ['red', 'blue', 'white'] : ['red', 'blue', 'white', 'orange'];
  ids.forEach((playerId, index) => {
    state = applyIntent(state, playerId, { type: 'claimSeat', seatColor: seatColors[index] as never });
    state = applyIntent(state, playerId, { type: 'setReady', ready: true });
  });
  return { state, ids };
}

function createRunningState(overrides: Partial<GameState> = {}): { state: GameState; ids: string[] } {
  const initial = createInitialGameState(createConfig());
  const joined = joinPlayers(initial, ['Alice', 'Bob', 'Cara', 'Dylan']);
  const fixed = createFixedTutorialBoard();
  const [alice, bob, cara, dylan] = joined.ids;
  const state: GameState = {
    ...joined.state,
    status: 'inProgress',
    board: fixed.board,
    bank: createResourceBank(),
    developmentDeck: fixed.developmentDeck,
    discardedDevelopmentCards: [],
    turn: {
      number: 1,
      activePlayerId: alice,
      phase: 'action',
      dice: [4, 4],
      rolledThisTurn: true,
      developmentCardPlayed: false
    },
    setup: {
      mode: 'fixedTutorial',
      firstPlayerId: alice,
      firstPlayerRolls: [],
      placementOrder: [],
      placementIndex: 0,
      pendingRoadOrigin: null
    },
    pendingPrompt: null,
    pendingTrade: null,
    awards: {
      longestRouteHolderId: null,
      longestRouteLength: 0,
      largestArmyHolderId: null,
      largestArmySize: 0
    },
    players: {
      [alice]: {
        ...joined.state.players[alice],
        seatColor: 'red',
        ready: true,
        resources: { wood: 6, brick: 6, wool: 6, wheat: 6, ore: 6 },
        connected: true
      },
      [bob]: {
        ...joined.state.players[bob],
        seatColor: 'blue',
        ready: true,
        resources: { wood: 6, brick: 6, wool: 6, wheat: 6, ore: 6 },
        connected: true
      },
      [cara]: {
        ...joined.state.players[cara],
        seatColor: 'white',
        ready: true,
        resources: { wood: 6, brick: 6, wool: 6, wheat: 6, ore: 6 },
        connected: true
      },
      [dylan]: {
        ...joined.state.players[dylan],
        seatColor: 'orange',
        ready: true,
        resources: { wood: 6, brick: 6, wool: 6, wheat: 6, ore: 6 },
        connected: true
      }
    },
    ...overrides
  };
  return { state, ids: joined.ids };
}

function findRngStateForTotal(total: number): number {
  for (let candidate = 1; candidate < 500000; candidate += 1) {
    const first = nextRandomInt(candidate, 6);
    const second = nextRandomInt(first.nextState, 6);
    if (first.value + second.value + 2 === total) {
      return candidate;
    }
  }
  throw new Error(`No RNG state found for total ${total}.`);
}

function getHexBy(board: BoardState, predicate: (hex: BoardState['hexes'][string]) => boolean) {
  const hex = Object.values(board.hexes).find(predicate);
  if (!hex) {
    throw new Error('Hex not found for predicate.');
  }
  return hex;
}

function getResourceForHex(hex: BoardState['hexes'][string]): ResourceType {
  if (hex.terrain === 'desert') {
    throw new Error('Desert hex does not produce resources.');
  }
  const resourceByTerrain = {
    forest: 'wood',
    hills: 'brick',
    pasture: 'wool',
    fields: 'wheat',
    mountains: 'ore'
  } as const;
  return resourceByTerrain[hex.terrain];
}

function pickFirst<T>(values: T[], message: string): T {
  const first = values[0];
  if (first === undefined) {
    throw new Error(message);
  }
  return first;
}

function findPath(board: BoardState, startIntersectionId: string, steps: number): { edges: string[]; intersections: string[] } {
  const dfs = (intersectionId: string, remaining: number, visitedEdges: Set<string>, intersections: string[], edges: string[]): { edges: string[]; intersections: string[] } | null => {
    if (remaining === 0) {
      return { edges, intersections };
    }
    for (const edgeId of board.intersections[intersectionId].adjacentEdgeIds) {
      if (visitedEdges.has(edgeId)) {
        continue;
      }
      visitedEdges.add(edgeId);
      const edge = board.edges[edgeId];
      const nextIntersection = edge.intersectionIds[0] === intersectionId ? edge.intersectionIds[1] : edge.intersectionIds[0];
      const result = dfs(nextIntersection, remaining - 1, visitedEdges, [...intersections, nextIntersection], [...edges, edgeId]);
      visitedEdges.delete(edgeId);
      if (result) {
        return result;
      }
    }
    return null;
  };
  const result = dfs(startIntersectionId, steps, new Set(), [startIntersectionId], []);
  if (!result) {
    throw new Error('No path found.');
  }
  return result;
}

describe('game engine', () => {
  test('supports legal initial placements and snake-order setup prompts', () => {
    const lobby = createLobbyState(3, 'variable', ['Alice', 'Bob', 'Cara']);
    let state = applyIntent(lobby.state, lobby.ids[0], { type: 'startGame' });
    expect(state.pendingPrompt?.type).toBe('setupSettlement');
    const firstLegal = state.pendingPrompt?.type === 'setupSettlement'
      ? state.pendingPrompt.playerId
      : null;
    expect(firstLegal).toBeTruthy();
    const setupPlayerId = state.pendingPrompt?.type === 'setupSettlement' ? state.pendingPrompt.playerId : lobby.ids[0];

    const intersectionId = getLegalSettlementIntersectionIds(
      state,
      setupPlayerId,
      true
    )[0];
    state = applyIntent(state, setupPlayerId, {
      type: 'buildSettlement',
      intersectionId
    });
    expect(state.pendingPrompt?.type).toBe('setupRoad');
    expect(state.setup?.placementIndex).toBe(0);

    const roadPlayerId = state.pendingPrompt?.type === 'setupRoad' ? state.pendingPrompt.playerId : setupPlayerId;
    const roadEdgeId = state.pendingPrompt?.type === 'setupRoad'
      ? getLegalRoadEdgeIds(state, roadPlayerId, state.pendingPrompt.originIntersectionId)[0]
      : null;
    expect(roadEdgeId).toBeTruthy();

    state = applyIntent(state, roadPlayerId, {
      type: 'buildRoad',
      edgeId: roadEdgeId!
    });
    expect(state.setup?.placementIndex).toBe(1);
  });

  test('enforces the settlement distance rule', () => {
    const running = createRunningState();
    const board = running.state.board!;
    const intersectionId = Object.keys(board.intersections)[0];
    board.buildings[intersectionId] = {
      playerId: running.ids[0],
      type: 'settlement'
    };
    const adjacent = board.edges[board.intersections[intersectionId].adjacentEdgeIds[0]].intersectionIds.find((id) => id !== intersectionId)!;
    const result = expectRuleError(running.state, running.ids[0], {
      type: 'buildSettlement',
      intersectionId: adjacent
    });
    expect(result).toBe('illegal_settlement');
  });

  test('blocks road continuation through an opponent building', () => {
    const running = createRunningState();
    const board = running.state.board!;
    const path = findPath(board, Object.keys(board.intersections)[0], 3);
    board.roads[path.edges[0]] = { playerId: running.ids[0] };
    running.state.players[running.ids[0]].roadsRemaining -= 1;
    board.buildings[path.intersections[1]] = { playerId: running.ids[1], type: 'settlement' };
    const error = expectRuleError(running.state, running.ids[0], {
      type: 'buildRoad',
      edgeId: path.edges[1]
    });
    expect(error).toBe('illegal_road');
  });

  test('produces resources for settlements and cities on a matching roll', () => {
    const running = createRunningState();
    const board = running.state.board!;
    const hex = getHexBy(board, (candidate) => candidate.numberToken === 5 && candidate.terrain !== 'desert');
    const resource = getResourceForHex(hex);
    board.buildings[hex.intersectionIds[0]] = { playerId: running.ids[0], type: 'settlement' };
    board.buildings[hex.intersectionIds[2]] = { playerId: running.ids[1], type: 'city' };
    running.state.turn = {
      ...running.state.turn,
      phase: 'preRoll',
      rolledThisTurn: false,
      activePlayerId: running.ids[0]
    };
    running.state.rngState = findRngStateForTotal(5);
    const nextState = applyIntent(running.state, running.ids[0], { type: 'rollDice' });
    expect(nextState.players[running.ids[0]].resources[resource]).toBe(7);
    expect(nextState.players[running.ids[1]].resources[resource]).toBe(8);
  });

  test('handles rolling 7, discarding, moving the robber, and stealing', () => {
    const running = createRunningState();
    const board = running.state.board!;
    const targetHex = getHexBy(board, (candidate) => candidate.terrain !== 'desert');
    board.buildings[targetHex.intersectionIds[0]] = { playerId: running.ids[1], type: 'settlement' };
    running.state.players[running.ids[0]].resources = { wood: 1, brick: 0, wool: 0, wheat: 0, ore: 0 };
    running.state.players[running.ids[1]].resources = { wood: 4, brick: 4, wool: 0, wheat: 0, ore: 1 };
    running.state.players[running.ids[2]].resources = { wood: 0, brick: 0, wool: 8, wheat: 0, ore: 0 };
    running.state.players[running.ids[3]].resources = { wood: 0, brick: 0, wool: 0, wheat: 0, ore: 0 };
    running.state.turn = {
      ...running.state.turn,
      phase: 'preRoll',
      rolledThisTurn: false,
      activePlayerId: running.ids[0]
    };
    running.state.rngState = findRngStateForTotal(7);

    let state = applyIntent(running.state, running.ids[0], { type: 'rollDice' });
    expect(state.pendingPrompt?.type).toBe('discard');
    state = applyIntent(state, running.ids[1], {
      type: 'submitDiscard',
      cards: { wood: 4, brick: 0, wool: 0, wheat: 0, ore: 0 }
    });
    state = applyIntent(state, running.ids[2], {
      type: 'submitDiscard',
      cards: { wood: 0, brick: 0, wool: 4, wheat: 0, ore: 0 }
    });
    expect(state.pendingPrompt?.type).toBe('moveRobber');
    state = applyIntent(state, running.ids[0], { type: 'moveRobber', hexId: targetHex.id });
    expect(state.pendingPrompt?.type).toBe('robPlayer');
    const activeBeforeSteal = Object.values(state.players[running.ids[0]].resources).reduce((sum, value) => sum + value, 0);
    const targetBeforeSteal = Object.values(state.players[running.ids[1]].resources).reduce((sum, value) => sum + value, 0);
    state = applyIntent(state, running.ids[0], { type: 'robPlayer', targetPlayerId: running.ids[1] });
    const activeAfterSteal = Object.values(state.players[running.ids[0]].resources).reduce((sum, value) => sum + value, 0);
    const targetAfterSteal = Object.values(state.players[running.ids[1]].resources).reduce((sum, value) => sum + value, 0);
    expect(activeAfterSteal).toBe(activeBeforeSteal + 1);
    expect(targetAfterSteal).toBe(targetBeforeSteal - 1);
  });

  test('supports player trades and port/bank trades', () => {
    const running = createRunningState();
    let state = running.state;
    state.players[running.ids[0]].resources = { wood: 1, brick: 0, wool: 0, wheat: 0, ore: 0 };
    state.players[running.ids[1]].resources = { wood: 0, brick: 1, wool: 0, wheat: 0, ore: 0 };
    state = applyIntent(state, running.ids[0], {
      type: 'offerTrade',
      responderId: running.ids[1],
      offered: { wood: 1, brick: 0, wool: 0, wheat: 0, ore: 0 },
      requested: { wood: 0, brick: 1, wool: 0, wheat: 0, ore: 0 }
    });
    state = applyIntent(state, running.ids[1], { type: 'respondTrade', offerId: state.pendingTrade!.offer.id, response: 'accept' });
    expect(state.players[running.ids[0]].resources.brick).toBe(1);
    expect(state.players[running.ids[1]].resources.wood).toBe(1);

    const board = state.board!;
    const woodPort = Object.values(board.ports).find((port) => port.resource === 'wood')!;
    board.buildings[woodPort.intersectionIds[0]] = { playerId: running.ids[0], type: 'settlement' };
    state.players[running.ids[0]].resources = { wood: 2, brick: 0, wool: 0, wheat: 0, ore: 0 };
    state = applyIntent(state, running.ids[0], { type: 'bankTrade', give: 'wood', receive: 'ore', rate: 2 });
    expect(state.players[running.ids[0]].resources.ore).toBe(1);
  });

  test('prevents playing a development card on the same turn it was bought', () => {
    const running = createRunningState();
    running.state.developmentDeck = ['knight', ...running.state.developmentDeck];
    const bought = applyIntent(running.state, running.ids[0], { type: 'buyDevelopmentCard' });
    const cardId = bought.players[running.ids[0]].developmentCards[0].id;
    const error = expectRuleError(bought, running.ids[0], { type: 'playDevelopmentCard', cardId });
    expect(error).toBe('new_dev_card_timing');
  });

  test('computes longest route through branches and updates when broken', () => {
    const running = createRunningState();
    const board = running.state.board!;
    const path = findPath(board, Object.keys(board.intersections)[0], 5);
    for (const edgeId of path.edges) {
      board.roads[edgeId] = { playerId: running.ids[0] };
    }
    const branchStart = path.intersections[2];
    const branchEdge = board.intersections[branchStart].adjacentEdgeIds.find((edgeId) => !path.edges.includes(edgeId))!;
    board.roads[branchEdge] = { playerId: running.ids[0] };
    expect(calculateLongestRouteLength(running.state, running.ids[0])).toBe(5);
    board.buildings[branchStart] = { playerId: running.ids[1], type: 'settlement' };
    expect(calculateLongestRouteLength(running.state, running.ids[0])).toBeLessThan(5);
  });

  test('transfers Largest Army only when another player exceeds the current total', () => {
    const running = createRunningState();
    running.state.players[running.ids[0]].playedKnights = 3;
    let awards = computeAwards(running.state);
    expect(awards.largestArmyHolderId).toBe(running.ids[0]);
    running.state.awards = awards;
    running.state.players[running.ids[1]].playedKnights = 3;
    awards = computeAwards(running.state);
    expect(awards.largestArmyHolderId).toBe(running.ids[0]);
    running.state.players[running.ids[1]].playedKnights = 4;
    awards = computeAwards(running.state);
    expect(awards.largestArmyHolderId).toBe(running.ids[1]);
  });

  test('applies the supply shortage rule correctly', () => {
    const running = createRunningState();
    const board = running.state.board!;
    const shortageHex = getHexBy(board, (candidate) => candidate.numberToken === 11 && candidate.terrain !== 'desert');
    const shortageResource = getResourceForHex(shortageHex);
    board.buildings[shortageHex.intersectionIds[0]] = { playerId: running.ids[0], type: 'settlement' };
    board.buildings[shortageHex.intersectionIds[1]] = { playerId: running.ids[1], type: 'city' };
    running.state.bank[shortageResource] = 2;
    running.state.turn = {
      ...running.state.turn,
      phase: 'preRoll',
      rolledThisTurn: false,
      activePlayerId: running.ids[0]
    };
    running.state.rngState = findRngStateForTotal(11);
    let state = applyIntent(running.state, running.ids[0], { type: 'rollDice' });
    expect(state.players[running.ids[0]].resources[shortageResource]).toBe(6);
    expect(state.players[running.ids[1]].resources[shortageResource]).toBe(6);

    const solo = createRunningState();
    const soloHex = getHexBy(solo.state.board!, (candidate) => candidate.numberToken === 8 && candidate.terrain !== 'desert');
    const soloResource = getResourceForHex(soloHex);
    solo.state.board!.buildings[soloHex.intersectionIds[0]] = { playerId: solo.ids[0], type: 'city' };
    solo.state.bank[soloResource] = 1;
    solo.state.turn = {
      ...solo.state.turn,
      phase: 'preRoll',
      rolledThisTurn: false,
      activePlayerId: solo.ids[0]
    };
    solo.state.rngState = findRngStateForTotal(8);
    state = applyIntent(solo.state, solo.ids[0], { type: 'rollDice' });
    expect(state.players[solo.ids[0]].resources[soloResource]).toBe(7);
  });

  test('declares an immediate win when the active player reaches 10 points on their turn', () => {
    const running = createRunningState();
    const board = running.state.board!;
    const route = findPath(board, Object.keys(board.intersections)[0], 5);
    for (const edgeId of route.edges) {
      board.roads[edgeId] = { playerId: running.ids[0] };
    }
    const legalA = pickFirst(getLegalSettlementIntersectionIds(running.state, running.ids[0], true), 'Expected a legal initial placement.');
    board.buildings[legalA] = { playerId: running.ids[0], type: 'city' };
    const legalB = pickFirst(getLegalSettlementIntersectionIds(running.state, running.ids[0], true), 'Expected a second legal initial placement.');
    board.buildings[legalB] = { playerId: running.ids[0], type: 'settlement' };
    const legalC = pickFirst(getLegalSettlementIntersectionIds(running.state, running.ids[0], true), 'Expected a third legal initial placement.');
    board.buildings[legalC] = { playerId: running.ids[0], type: 'settlement' };
    running.state.players[running.ids[0]].playedKnights = 3;
    running.state.awards = computeAwards(running.state);
    running.state.players[running.ids[0]].developmentCards.push({
      id: 'vp-1',
      type: 'victoryPoint',
      acquiredTurn: 0,
      played: false,
      revealed: false
    });
    running.state.players[running.ids[0]].resources = { wood: 0, brick: 0, wool: 0, wheat: 2, ore: 3 };
    const winningIntersection = pickFirst(getLegalCityIntersectionIds(running.state, running.ids[0]), 'Expected a legal city upgrade.');
    const state = applyIntent(running.state, running.ids[0], {
      type: 'buildCity',
      intersectionId: winningIntersection
    });
    expect(state.winnerId).toBe(running.ids[0]);
  });
});
