import type { GameState, GameView, LegalActionsView, PendingPrompt, PublicPlayerView } from './types.js';
import { getLegalCityIntersectionIds, getLegalRoadEdgeIds, getLegalSettlementIntersectionIds, getTrueScore } from './engine.js';
import { resourceCountTotal } from './utils.js';

function buildLegalActions(state: GameState, viewerId: string): LegalActionsView {
  const empty: LegalActionsView = {
    roadEdgeIds: [],
    settlementIntersectionIds: [],
    cityIntersectionIds: [],
    robberHexIds: [],
    robTargetPlayerIds: []
  };
  if (!state.board || state.winnerId) {
    return empty;
  }
  if (state.pendingPrompt?.type === 'setupSettlement' && state.pendingPrompt.playerId === viewerId) {
    return {
      ...empty,
      settlementIntersectionIds: getLegalSettlementIntersectionIds(state, viewerId, true)
    };
  }
  if (state.pendingPrompt?.type === 'setupRoad' && state.pendingPrompt.playerId === viewerId) {
    return {
      ...empty,
      roadEdgeIds: getLegalRoadEdgeIds(state, viewerId, state.pendingPrompt.originIntersectionId)
    };
  }
  if (state.pendingPrompt?.type === 'moveRobber' && state.pendingPrompt.playerId === viewerId) {
    return {
      ...empty,
      robberHexIds: Object.values(state.board.hexes)
        .filter((hex) => !hex.hasRobber)
        .map((hex) => hex.id)
    };
  }
  if (state.pendingPrompt?.type === 'robPlayer' && state.pendingPrompt.playerId === viewerId) {
    return {
      ...empty,
      robTargetPlayerIds: [...state.pendingPrompt.candidatePlayerIds]
    };
  }
  if (state.pendingPrompt?.type === 'roadBuilding' && state.pendingPrompt.playerId === viewerId) {
    return {
      ...empty,
      roadEdgeIds: getLegalRoadEdgeIds(state, viewerId)
    };
  }
  if (state.turn.activePlayerId === viewerId && state.turn.phase === 'action' && !state.pendingPrompt) {
    return {
      ...empty,
      roadEdgeIds: getLegalRoadEdgeIds(state, viewerId),
      settlementIntersectionIds: getLegalSettlementIntersectionIds(state, viewerId, false),
      cityIntersectionIds: getLegalCityIntersectionIds(state, viewerId)
    };
  }
  return empty;
}

function projectPlayer(state: GameState, viewerId: string, playerId: string): PublicPlayerView {
  const player = state.players[playerId];
  const publicView: PublicPlayerView = {
    id: player.id,
    name: player.name,
    seatColor: player.seatColor,
    ready: player.ready,
    connected: player.connected,
    resourceCount: resourceCountTotal(player.resources),
    developmentCardCount: player.developmentCards.filter((card) => !card.revealed).length,
    visibleScore: state.board ? (() => {
      const settlements = Object.values(state.board!.buildings).filter((building) => building.playerId === player.id && building.type === 'settlement').length;
      const cities = Object.values(state.board!.buildings).filter((building) => building.playerId === player.id && building.type === 'city').length;
      const awards =
        (state.awards.longestRouteHolderId === player.id ? 2 : 0) +
        (state.awards.largestArmyHolderId === player.id ? 2 : 0);
      const revealedVp = player.developmentCards.filter((card) => card.type === 'victoryPoint' && card.revealed).length;
      return settlements + cities * 2 + awards + revealedVp;
    })() : 0,
    playedKnights: player.playedKnights,
    roadsRemaining: player.roadsRemaining,
    settlementsRemaining: player.settlementsRemaining,
    citiesRemaining: player.citiesRemaining
  };
  if (viewerId === playerId) {
    publicView.trueScore = state.board ? getTrueScore(state, playerId) : 0;
    publicView.resources = structuredClone(player.resources);
    publicView.developmentCards = structuredClone(player.developmentCards);
  }
  return publicView;
}

function sanitizePrompt(prompt: PendingPrompt, viewerId: string): PendingPrompt {
  if (!prompt) {
    return null;
  }
  if (prompt.type === 'discard') {
    if (prompt.playersToDiscard[viewerId]) {
      return {
        type: 'discard',
        playersToDiscard: {
          [viewerId]: prompt.playersToDiscard[viewerId]
        }
      };
    }
    return {
      type: 'discard',
      playersToDiscard: {}
    };
  }
  if ('playerId' in prompt && prompt.playerId !== viewerId && prompt.type !== 'robPlayer') {
    return prompt;
  }
  return prompt;
}

export function projectGameView(state: GameState, viewerId: string): GameView {
  return {
    roomId: state.roomId,
    config: state.config,
    version: state.version,
    status: state.status,
    viewerId,
    players: state.playerOrder.map((playerId) => projectPlayer(state, viewerId, playerId)),
    board: state.board ? structuredClone(state.board) : null,
    bankResourceCounts: structuredClone(state.bank),
    developmentDeckCount: state.developmentDeck.length,
    turn: structuredClone(state.turn),
    setup: state.setup ? structuredClone(state.setup) : null,
    pendingPrompt: sanitizePrompt(state.pendingPrompt, viewerId),
    pendingTrade: state.pendingTrade
      ? {
          offer: structuredClone(state.pendingTrade.offer),
          participants: [...state.pendingTrade.participants]
        }
      : null,
    awards: structuredClone(state.awards),
    winnerId: state.winnerId,
    eventLog: [...state.eventLog],
    legalActions: buildLegalActions(state, viewerId)
  };
}
