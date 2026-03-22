import { randomBytes, randomUUID } from 'node:crypto';
import {
  applyEvent,
  createConnectionDraft,
  createInitialGameState,
  createPlayerJoinedDraft,
  materializeEventDrafts,
  projectGameView,
  resolveIntent,
  toRuleError,
  type DomainEvent,
  type GameState,
  type GameView,
  type JoinPlayerInput,
  type PlayerIntent,
  type RoomConfig,
  type RuleError,
  type SetupMode
} from '@catan/game-core';
import { RoomRepository } from './storage.js';

export interface SessionInfo {
  playerId: string;
  secret: string;
  roomId: string;
}

export interface RoomSummary {
  roomId: string;
  status: GameState['status'];
  seatCount: 3 | 4;
  setupMode: SetupMode;
  playerCount: number;
}

export interface ServiceResult {
  state: GameState;
  events: DomainEvent[];
}

export class RoomService {
  private readonly rooms = new Map<string, GameState>();

  constructor(private readonly repository: RoomRepository, private readonly publicBaseUrl: string) {}

  createRoom(input: {
    displayName: string;
    seatCount: 3 | 4;
    setupMode: SetupMode;
    seed?: string;
  }): { session: SessionInfo; state: GameState; inviteUrl: string } {
    const roomId = randomUUID().slice(0, 8);
    const seed = input.seed ?? randomUUID();
    const config: RoomConfig = {
      roomId,
      publicBaseUrl: this.publicBaseUrl,
      seatCount: input.seatCount,
      setupMode: input.setupMode,
      seed
    };
    let state = createInitialGameState(config);
    const session = this.createSession(roomId);
    const events = materializeEventDrafts(roomId, state.version, [
      createPlayerJoinedDraft({
        id: session.playerId,
        name: input.displayName
      })
    ]);
    state = events.reduce((current, event) => applyEvent(current, event), state);
    this.repository.saveRoom(state, events);
    this.repository.saveSession({
      roomId,
      playerId: session.playerId,
      secret: session.secret,
      name: input.displayName
    });
    this.rooms.set(roomId, state);
    return {
      session,
      state,
      inviteUrl: `${this.publicBaseUrl}/room/${roomId}`
    };
  }

  joinRoom(roomId: string, displayName: string): { session: SessionInfo; state: GameState } {
    const state = this.getRoomState(roomId);
    if (!state) {
      throw new Error('Room not found.');
    }
    if (state.status !== 'lobby') {
      throw new Error('This room has already started.');
    }
    if (state.playerOrder.length >= state.config.seatCount) {
      throw new Error('This room is full.');
    }
    const session = this.createSession(roomId);
    const events = materializeEventDrafts(roomId, state.version, [
      createPlayerJoinedDraft({
        id: session.playerId,
        name: displayName
      })
    ]);
    const nextState = events.reduce((current, event) => applyEvent(current, event), state);
    this.persist(nextState, events);
    this.repository.saveSession({
      roomId,
      playerId: session.playerId,
      secret: session.secret,
      name: displayName
    });
    return {
      session,
      state: nextState
    };
  }

  identify(roomId: string, playerId: string, secret: string): GameState {
    const state = this.getRoomState(roomId);
    if (!state) {
      throw new Error('Room not found.');
    }
    const session = this.repository.loadSession(roomId, playerId);
    if (!session || session.secret !== secret) {
      throw new Error('Invalid player secret.');
    }
    const events = materializeEventDrafts(roomId, state.version, [createConnectionDraft(playerId, true)]);
    const nextState = events.reduce((current, event) => applyEvent(current, event), state);
    this.persist(nextState, events);
    return nextState;
  }

  disconnect(roomId: string, playerId: string): GameState | null {
    const state = this.getRoomState(roomId);
    if (!state || !state.players[playerId]) {
      return state;
    }
    const events = materializeEventDrafts(roomId, state.version, [createConnectionDraft(playerId, false)]);
    const nextState = events.reduce((current, event) => applyEvent(current, event), state);
    this.persist(nextState, events);
    return nextState;
  }

  handleIntent(roomId: string, playerId: string, intent: PlayerIntent): ServiceResult | RuleError {
    const state = this.getRoomState(roomId);
    if (!state) {
      return {
        code: 'room_not_found',
        message: 'Room not found.'
      };
    }
    try {
      const resolved = resolveIntent(state, playerId, intent);
      const events = materializeEventDrafts(roomId, state.version, resolved.events);
      const nextState = events.reduce((current, event) => applyEvent(current, event), state);
      this.persist(nextState, events);
      return {
        state: nextState,
        events
      };
    } catch (error) {
      return toRuleError(error);
    }
  }

  getRoomView(roomId: string, playerId: string): GameView | null {
    const state = this.getRoomState(roomId);
    if (!state || !state.players[playerId]) {
      return null;
    }
    return projectGameView(state, playerId);
  }

  getRoomSummary(roomId: string): RoomSummary | null {
    const state = this.getRoomState(roomId);
    if (!state) {
      return null;
    }
    return {
      roomId,
      status: state.status,
      seatCount: state.config.seatCount,
      setupMode: state.config.setupMode,
      playerCount: state.playerOrder.length
    };
  }

  private getRoomState(roomId: string): GameState | null {
    const cached = this.rooms.get(roomId);
    if (cached) {
      return cached;
    }
    const loaded = this.repository.loadRoom(roomId);
    if (loaded) {
      this.rooms.set(roomId, loaded);
    }
    return loaded;
  }

  private persist(state: GameState, events: DomainEvent[]): void {
    this.rooms.set(state.roomId, state);
    this.repository.saveRoom(state, events);
  }

  private createSession(roomId: string): SessionInfo {
    return {
      roomId,
      playerId: randomUUID(),
      secret: randomBytes(24).toString('hex')
    };
  }
}

