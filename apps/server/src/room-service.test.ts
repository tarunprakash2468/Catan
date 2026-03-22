import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFixedTutorialBoard, type GameState } from '@catan/game-core';
import { afterEach, describe, expect, test } from 'vitest';
import { RoomService } from './room-service.js';
import { RoomRepository } from './storage.js';

function createHarness() {
  const directory = mkdtempSync(join(tmpdir(), 'catan-room-service-'));
  const sqlitePath = join(directory, 'rooms.sqlite');
  const repository = new RoomRepository(sqlitePath);
  const service = new RoomService(repository, 'http://localhost:3000');
  return {
    directory,
    sqlitePath,
    repository,
    service
  };
}

function cleanupHarness(directory: string): void {
  rmSync(directory, { recursive: true, force: true });
}

function assertState(result: ReturnType<RoomService['handleIntent']>): GameState {
  if ('code' in result) {
    throw new Error(`Expected state but received rule error: ${result.code}`);
  }
  return result.state;
}

const harnesses: string[] = [];

afterEach(() => {
  while (harnesses.length) {
    cleanupHarness(harnesses.pop()!);
  }
});

describe('RoomService integration', () => {
  test('creates rooms, joins players, reconnects, and rejects invalid secrets', () => {
    const harness = createHarness();
    harnesses.push(harness.directory);

    const created = harness.service.createRoom({
      displayName: 'Alice',
      seatCount: 3,
      setupMode: 'variable',
      seed: 'integration-seed'
    });
    const bob = harness.service.joinRoom(created.session.roomId, 'Bob');
    const cara = harness.service.joinRoom(created.session.roomId, 'Cara');

    expect(created.inviteUrl).toBe(`http://localhost:3000/room/${created.session.roomId}`);
    expect(harness.service.getRoomSummary(created.session.roomId)).toMatchObject({
      roomId: created.session.roomId,
      seatCount: 3,
      setupMode: 'variable',
      playerCount: 3
    });

    const connected = harness.service.identify(created.session.roomId, created.session.playerId, created.session.secret);
    expect(connected.players[created.session.playerId].connected).toBe(true);

    const afterDisconnect = harness.service.disconnect(created.session.roomId, created.session.playerId);
    expect(afterDisconnect?.players[created.session.playerId].connected).toBe(false);

    expect(() => harness.service.identify(created.session.roomId, created.session.playerId, 'bad-secret')).toThrow('Invalid player secret.');

    expect(bob.state.players[bob.session.playerId].name).toBe('Bob');
    expect(cara.state.players[cara.session.playerId].name).toBe('Cara');
  });

  test('reloads persisted snapshots after service restart and continues from the stored version', () => {
    const harness = createHarness();
    harnesses.push(harness.directory);

    const created = harness.service.createRoom({
      displayName: 'Alice',
      seatCount: 3,
      setupMode: 'variable',
      seed: 'restart-seed'
    });

    let state = assertState(harness.service.handleIntent(created.session.roomId, created.session.playerId, {
      type: 'claimSeat',
      seatColor: 'red'
    }));
    state = assertState(harness.service.handleIntent(created.session.roomId, created.session.playerId, {
      type: 'setReady',
      ready: true
    }));

    const versionBeforeRestart = state.version;
    const restartedRepository = new RoomRepository(harness.sqlitePath);
    const restartedService = new RoomService(restartedRepository, 'http://localhost:3000');

    const restoredView = restartedService.getRoomView(created.session.roomId, created.session.playerId);
    expect(restoredView).not.toBeNull();
    expect(restoredView?.version).toBe(versionBeforeRestart);
    expect(restoredView?.players[0]).toMatchObject({
      id: created.session.playerId,
      seatColor: 'red',
      ready: true
    });

    const continued = restartedService.handleIntent(created.session.roomId, created.session.playerId, {
      type: 'setReady',
      ready: false
    });
    if ('code' in continued) {
      throw new Error(`Unexpected rule error after restart: ${continued.code}`);
    }
    expect(continued.state.version).toBeGreaterThan(versionBeforeRestart);
    expect(continued.state.players[created.session.playerId].ready).toBe(false);
  });

  test('projects hidden information separately for each viewer', () => {
    const harness = createHarness();
    harnesses.push(harness.directory);

    const created = harness.service.createRoom({
      displayName: 'Alice',
      seatCount: 3,
      setupMode: 'variable',
      seed: 'projection-seed'
    });
    const bob = harness.service.joinRoom(created.session.roomId, 'Bob');

    const persisted = harness.repository.loadRoom(created.session.roomId)!;
    const board = createFixedTutorialBoard().board;
    const intersectionIds = Object.keys(board.intersections);

    board.buildings[intersectionIds[0]] = { playerId: created.session.playerId, type: 'settlement' };
    board.buildings[intersectionIds[3]] = { playerId: bob.session.playerId, type: 'city' };

    persisted.board = board;
    persisted.status = 'inProgress';
    persisted.turn = {
      number: 1,
      activePlayerId: created.session.playerId,
      phase: 'action',
      dice: [4, 3],
      rolledThisTurn: true,
      developmentCardPlayed: false
    };
    persisted.players[created.session.playerId].resources = { wood: 2, brick: 1, wool: 0, wheat: 3, ore: 1 };
    persisted.players[bob.session.playerId].resources = { wood: 0, brick: 2, wool: 2, wheat: 0, ore: 0 };
    persisted.players[created.session.playerId].developmentCards = [
      {
        id: 'dev-vp',
        type: 'victoryPoint',
        acquiredTurn: 0,
        played: false,
        revealed: false
      }
    ];
    persisted.players[bob.session.playerId].developmentCards = [
      {
        id: 'dev-knight',
        type: 'knight',
        acquiredTurn: 0,
        played: false,
        revealed: false
      }
    ];
    persisted.awards = {
      longestRouteHolderId: created.session.playerId,
      longestRouteLength: 5,
      largestArmyHolderId: null,
      largestArmySize: 0
    };
    harness.repository.saveRoom(persisted, []);

    const restartedRepository = new RoomRepository(harness.sqlitePath);
    const restartedService = new RoomService(restartedRepository, 'http://localhost:3000');

    const aliceView = restartedService.getRoomView(created.session.roomId, created.session.playerId)!;
    const bobView = restartedService.getRoomView(created.session.roomId, bob.session.playerId)!;

    const aliceSelf = aliceView.players.find((player) => player.id === created.session.playerId)!;
    const aliceFromBob = bobView.players.find((player) => player.id === created.session.playerId)!;
    const bobSelf = bobView.players.find((player) => player.id === bob.session.playerId)!;

    expect(aliceSelf.resources).toEqual({ wood: 2, brick: 1, wool: 0, wheat: 3, ore: 1 });
    expect(aliceSelf.developmentCards?.map((card) => card.type)).toEqual(['victoryPoint']);
    expect(aliceSelf.trueScore).toBeGreaterThan(aliceSelf.visibleScore);

    expect(aliceFromBob.resources).toBeUndefined();
    expect(aliceFromBob.developmentCards).toBeUndefined();
    expect(aliceFromBob.trueScore).toBeUndefined();
    expect(aliceFromBob.resourceCount).toBe(7);
    expect(aliceFromBob.developmentCardCount).toBe(1);

    expect(bobSelf.resources).toEqual({ wood: 0, brick: 2, wool: 2, wheat: 0, ore: 0 });
    expect(bobSelf.developmentCards?.map((card) => card.type)).toEqual(['knight']);
  });
});
