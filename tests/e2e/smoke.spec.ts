import { expect, test, type Page } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';
import type { GameView, PlayerIntent, ResourceCounts, ResourceType } from '@catan/game-core';

type StoredSession = {
  playerId: string;
  secret: string;
};

const RESOURCE_TYPES: ResourceType[] = ['wood', 'brick', 'wool', 'wheat', 'ore'];

function emptyCounts(): ResourceCounts {
  return {
    wood: 0,
    brick: 0,
    wool: 0,
    wheat: 0,
    ore: 0
  };
}

function pipValue(numberToken: number | null): number {
  switch (numberToken) {
    case 6:
    case 8:
      return 5;
    case 5:
    case 9:
      return 4;
    case 4:
    case 10:
      return 3;
    case 3:
    case 11:
      return 2;
    case 2:
    case 12:
      return 1;
    default:
      return 0;
  }
}

function chooseDiscard(resources: ResourceCounts, count: number): ResourceCounts {
  const remaining = { ...resources };
  const discard = emptyCounts();
  for (let index = 0; index < count; index += 1) {
    const resource = [...RESOURCE_TYPES].sort((left, right) => remaining[right] - remaining[left])[0];
    discard[resource] += 1;
    remaining[resource] -= 1;
  }
  return discard;
}

function parseRoomId(url: string): string {
  const roomId = new URL(url).pathname.split('/').pop();
  if (!roomId) {
    throw new Error(`Could not parse room id from ${url}`);
  }
  return roomId;
}

async function getSession(page: Page, roomId: string): Promise<StoredSession> {
  const session = await page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as StoredSession;
  }, `catan:room:${roomId}:session`);
  if (!session) {
    throw new Error(`Missing stored session for room ${roomId}`);
  }
  return session;
}

async function createRoom(page: Page, name: string): Promise<string> {
  await page.goto('/');
  await page.getByTestId('create-display-name').fill(name);
  await page.getByTestId('create-seat-count').selectOption('3');
  await page.getByTestId('create-room').click();
  await expect(page).toHaveURL(/\/room\//);
  await expect(page.getByTestId('share-url')).toBeVisible();
  return parseRoomId(page.url());
}

async function joinRoom(page: Page, roomId: string, name: string): Promise<void> {
  await page.goto(`/room/${roomId}`);
  await page.getByTestId('join-display-name').fill(name);
  await page.getByTestId('join-room').click();
  await expect(page.getByTestId('share-url')).toContainText(`/room/${roomId}`);
}

async function claimSeatAndReady(page: Page, seatColor: 'red' | 'blue' | 'white'): Promise<void> {
  await page.getByTestId(`seat-${seatColor}`).click();
  await page.getByTestId('ready-toggle').click();
}

class RealtimePlayer {
  readonly socket: Socket;
  view!: GameView;
  private readonly waiters = new Set<{
    predicate: (view: GameView) => boolean;
    resolve: (view: GameView) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  constructor(
    private readonly baseURL: string,
    readonly roomId: string,
    readonly session: StoredSession
  ) {
    this.socket = io(baseURL, {
      autoConnect: false,
      transports: ['websocket']
    });
    this.socket.on('room:update', (payload: { view: GameView }) => {
      this.view = payload.view;
      this.flushWaiters();
    });
  }

  get playerId(): string {
    return this.session.playerId;
  }

  async connect(): Promise<void> {
    this.socket.connect();
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out identifying socket player.')), 15000);
      this.socket.emit(
        'identify',
        {
          roomId: this.roomId,
          playerId: this.session.playerId,
          secret: this.session.secret
        },
        (response: { ok: boolean; message?: string; view?: GameView }) => {
          clearTimeout(timeout);
          if (!response.ok || !response.view) {
            reject(new Error(response.message ?? 'Failed to identify socket player.'));
            return;
          }
          this.view = response.view;
          resolve();
        }
      );
    });
  }

  waitFor(predicate: (view: GameView) => boolean, timeoutMs = 15000): Promise<GameView> {
    if (this.view && predicate(this.view)) {
      return Promise.resolve(this.view);
    }
    return new Promise<GameView>((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters.delete(waiter);
          reject(new Error('Timed out waiting for player view update.'));
        }, timeoutMs)
      };
      this.waiters.add(waiter);
    });
  }

  async sendIntent(intent: PlayerIntent): Promise<GameView> {
    const previousVersion = this.view.version;
    return new Promise<GameView>((resolve, reject) => {
      const waiter = {
        predicate: (view: GameView) => view.version > previousVersion,
        resolve: (view: GameView) => {
          clearTimeout(waiter.timer);
          this.waiters.delete(waiter);
          resolve(view);
        },
        reject: (error: Error) => {
          clearTimeout(waiter.timer);
          this.waiters.delete(waiter);
          reject(error);
        },
        timer: setTimeout(() => {
          this.waiters.delete(waiter);
          reject(new Error('Timed out waiting for socket intent result.'));
        }, 15000)
      };

      this.waiters.add(waiter);
      this.socket.emit(
        'intent',
        {
          roomId: this.roomId,
          playerId: this.session.playerId,
          intent
        },
        (response: { ok: boolean; error?: { message: string } }) => {
          if (!response.ok) {
            waiter.reject(new Error(
              `${intent.type}: ${response.error?.message ?? 'Socket intent failed.'} ` +
              `(player=${this.playerId}, active=${this.view.turn.activePlayerId}, phase=${this.view.turn.phase}, prompt=${this.view.pendingPrompt?.type ?? 'none'}, promptPlayer=${'playerId' in (this.view.pendingPrompt ?? {}) ? this.view.pendingPrompt.playerId : 'n/a'})`
            ));
          }
        }
      );
    });
  }

  close(): void {
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Socket closed.'));
    }
    this.waiters.clear();
    this.socket.disconnect();
  }

  private flushWaiters(): void {
    for (const waiter of [...this.waiters]) {
      if (!waiter.predicate(this.view)) {
        continue;
      }
      clearTimeout(waiter.timer);
      this.waiters.delete(waiter);
      waiter.resolve(this.view);
    }
  }
}

function selfView(player: RealtimePlayer) {
  const self = player.view.players.find((candidate) => candidate.id === player.playerId);
  if (!self) {
    throw new Error(`Missing self view for ${player.playerId}`);
  }
  return self;
}

function intersectionScore(view: GameView, intersectionId: string, prioritizeResources: boolean): number {
  const board = view.board;
  if (!board) {
    return 0;
  }
  const intersection = board.intersections[intersectionId];
  const adjacentHexes = intersection.adjacentHexIds.map((hexId) => board.hexes[hexId]);
  const resources = new Set(
    adjacentHexes
      .map((hex) => {
        switch (hex.terrain) {
          case 'forest':
            return 'wood';
          case 'hills':
            return 'brick';
          case 'pasture':
            return 'wool';
          case 'fields':
            return 'wheat';
          case 'mountains':
            return 'ore';
          default:
            return null;
        }
      })
      .filter((resource): resource is ResourceType => Boolean(resource))
  );
  const pipScore = adjacentHexes.reduce((sum, hex) => sum + pipValue(hex.numberToken), 0);
  return pipScore + resources.size * (prioritizeResources ? 8 : 3) + adjacentHexes.length * (prioritizeResources ? 3 : 1) + (intersection.portId ? 2 : 0);
}

function chooseSetupSettlement(player: RealtimePlayer): string {
  const prompt = player.view.pendingPrompt;
  if (!prompt || prompt.type !== 'setupSettlement') {
    throw new Error('Expected setup settlement prompt.');
  }
  const prioritizeResources = prompt.step >= player.view.config.seatCount;
  return [...player.view.legalActions.settlementIntersectionIds].sort(
    (left, right) => intersectionScore(player.view, right, prioritizeResources) - intersectionScore(player.view, left, prioritizeResources)
  )[0]!;
}

function chooseSetupRoad(player: RealtimePlayer): string {
  const prompt = player.view.pendingPrompt;
  const board = player.view.board;
  if (!prompt || prompt.type !== 'setupRoad' || !board) {
    throw new Error('Expected setup road prompt.');
  }
  return [...player.view.legalActions.roadEdgeIds].sort((left, right) => {
    const leftEdge = board.edges[left];
    const rightEdge = board.edges[right];
    const leftEndpoint = leftEdge.intersectionIds.find((intersectionId) => intersectionId !== prompt.originIntersectionId) ?? leftEdge.intersectionIds[0];
    const rightEndpoint = rightEdge.intersectionIds.find((intersectionId) => intersectionId !== prompt.originIntersectionId) ?? rightEdge.intersectionIds[0];
    return intersectionScore(player.view, rightEndpoint, false) - intersectionScore(player.view, leftEndpoint, false);
  })[0]!;
}

async function syncPlayers(players: RealtimePlayer[], version: number): Promise<void> {
  await Promise.all(players.map((player) => player.waitFor((view) => view.version >= version)));
}

async function completeInitialPlacements(players: RealtimePlayer[]): Promise<void> {
  for (let step = 0; step < 30; step += 1) {
    await syncPlayers(players, Math.max(...players.map((player) => player.view.version)));
    const actor = players.find((player) => {
      const prompt = player.view.pendingPrompt;
      return Boolean(prompt && (prompt.type === 'setupSettlement' || prompt.type === 'setupRoad') && prompt.playerId === player.playerId);
    });
    if (!actor) {
      return;
    }
    if (actor.view.pendingPrompt?.type === 'setupSettlement') {
      const nextView = await actor.sendIntent({
        type: 'buildSettlement',
        intersectionId: chooseSetupSettlement(actor)
      });
      await syncPlayers(players, nextView.version);
    } else {
      const nextView = await actor.sendIntent({
        type: 'buildRoad',
        edgeId: chooseSetupRoad(actor)
      });
      await syncPlayers(players, nextView.version);
    }
  }
  throw new Error('Initial placement loop did not complete.');
}

async function resolveBlockingPrompts(activePlayer: RealtimePlayer, players: RealtimePlayer[]): Promise<void> {
  for (let guard = 0; guard < 20; guard += 1) {
    const prompt = activePlayer.view.pendingPrompt;
    if (!prompt) {
      return;
    }
    if (prompt.type === 'discard') {
      for (const player of players) {
        const playerPrompt = player.view.pendingPrompt;
        const discardCount = playerPrompt?.type === 'discard' ? playerPrompt.playersToDiscard[player.playerId] : 0;
        if (!discardCount) {
          continue;
        }
        const nextView = await player.sendIntent({
          type: 'submitDiscard',
          cards: chooseDiscard(selfView(player).resources!, discardCount)
        });
        await syncPlayers(players, nextView.version);
      }
      continue;
    }
    if (prompt.type === 'moveRobber') {
      const nextView = await activePlayer.sendIntent({
        type: 'moveRobber',
        hexId: activePlayer.view.legalActions.robberHexIds[0]!
      });
      await syncPlayers(players, nextView.version);
      continue;
    }
    if (prompt.type === 'robPlayer') {
      const nextView = await activePlayer.sendIntent({
        type: 'robPlayer',
        targetPlayerId: activePlayer.view.legalActions.robTargetPlayerIds[0]!
      });
      await syncPlayers(players, nextView.version);
      continue;
    }
    return;
  }
  throw new Error('Failed to resolve blocking prompt.');
}

async function maybeBuild(activePlayer: RealtimePlayer, players: RealtimePlayer[]): Promise<boolean> {
  const resources = selfView(activePlayer).resources!;
  const view = activePlayer.view;
  if (resources.wood >= 1 && resources.brick >= 1 && view.legalActions.roadEdgeIds.length > 0) {
    const nextView = await activePlayer.sendIntent({
      type: 'buildRoad',
      edgeId: view.legalActions.roadEdgeIds[0]!
    });
    await syncPlayers(players, nextView.version);
    return true;
  }
  if (
    resources.wood >= 1 &&
    resources.brick >= 1 &&
    resources.wool >= 1 &&
    resources.wheat >= 1 &&
    view.legalActions.settlementIntersectionIds.length > 0
  ) {
    const nextView = await activePlayer.sendIntent({
      type: 'buildSettlement',
      intersectionId: view.legalActions.settlementIntersectionIds[0]!
    });
    await syncPlayers(players, nextView.version);
    return true;
  }
  if (resources.ore >= 3 && resources.wheat >= 2 && view.legalActions.cityIntersectionIds.length > 0) {
    const nextView = await activePlayer.sendIntent({
      type: 'buildCity',
      intersectionId: view.legalActions.cityIntersectionIds[0]!
    });
    await syncPlayers(players, nextView.version);
    return true;
  }
  return false;
}

function findTradeOffer(activePlayer: RealtimePlayer, players: RealtimePlayer[]) {
  const activeResources = selfView(activePlayer).resources!;
  const wantsForRoad = activePlayer.view.legalActions.roadEdgeIds.length > 0
    ? RESOURCE_TYPES.filter((resource) => (resource === 'wood' || resource === 'brick') && activeResources[resource] === 0)
    : [];

  const desiredResources = wantsForRoad.length ? wantsForRoad : RESOURCE_TYPES;
  const offeredResources = [...RESOURCE_TYPES].sort((left, right) => activeResources[right] - activeResources[left]);

  for (const desired of desiredResources) {
    for (const target of players) {
      if (target.playerId === activePlayer.playerId) {
        continue;
      }
      const targetResources = selfView(target).resources!;
      if (targetResources[desired] <= 0) {
        continue;
      }
      for (const offered of offeredResources) {
        if (offered === desired || activeResources[offered] <= 0) {
          continue;
        }
        return {
          target,
          offered,
          desired
        };
      }
    }
  }
  return null;
}

async function maybeTrade(activePlayer: RealtimePlayer, players: RealtimePlayer[]): Promise<boolean> {
  const trade = findTradeOffer(activePlayer, players);
  if (!trade) {
    return false;
  }
  const offered = emptyCounts();
  offered[trade.offered] = 1;
  const requested = emptyCounts();
  requested[trade.desired] = 1;
  const tradeOpened = await activePlayer.sendIntent({
    type: 'offerTrade',
    responderId: trade.target.playerId,
    offered,
    requested
  });
  await syncPlayers(players, tradeOpened.version);
  const responderView = trade.target.view;
  const pendingTrade = responderView.pendingTrade;
  if (!pendingTrade) {
    return false;
  }
  const resolved = await trade.target.sendIntent({
    type: 'respondTrade',
    offerId: pendingTrade.offer.id,
    response: 'accept'
  });
  await syncPlayers(players, resolved.version);
  return true;
}

test('creates a room, joins three players, runs setup and gameplay, and reconnects after refresh', async ({ browser, baseURL }) => {
  const aliceContext = await browser.newContext();
  const bobContext = await browser.newContext();
  const caraContext = await browser.newContext();

  const alicePage = await aliceContext.newPage();
  const bobPage = await bobContext.newPage();
  const caraPage = await caraContext.newPage();

  const roomId = await createRoom(alicePage, 'Alice');
  await joinRoom(bobPage, roomId, 'Bob');
  await joinRoom(caraPage, roomId, 'Cara');

  await claimSeatAndReady(alicePage, 'red');
  await claimSeatAndReady(bobPage, 'blue');
  await claimSeatAndReady(caraPage, 'white');

  await alicePage.getByTestId('start-game').click();
  await expect(alicePage.getByTestId('prompt-banner')).toBeVisible();

  const aliceSession = await getSession(alicePage, roomId);
  const bobSession = await getSession(bobPage, roomId);
  const caraSession = await getSession(caraPage, roomId);

  const players = [
    new RealtimePlayer(baseURL!, roomId, aliceSession),
    new RealtimePlayer(baseURL!, roomId, bobSession),
    new RealtimePlayer(baseURL!, roomId, caraSession)
  ];

  try {
    await Promise.all(players.map((player) => player.connect()));
    await syncPlayers(players, Math.max(...players.map((player) => player.view.version)));
    await completeInitialPlacements(players);

    let completedTurns = 0;
    let completedTrade = false;
    let completedBuild = false;

    for (let step = 0; step < 30 && (!completedTrade || !completedBuild || completedTurns < 1); step += 1) {
      const activePlayer = players.find((player) => player.view.turn.activePlayerId === player.playerId);
      if (!activePlayer) {
        throw new Error('Missing active player socket.');
      }

      if (activePlayer.view.turn.phase === 'preRoll') {
        const rolled = await activePlayer.sendIntent({ type: 'rollDice' });
        await syncPlayers(players, rolled.version);
      }

      await resolveBlockingPrompts(activePlayer, players);

      if (!completedBuild) {
        completedBuild = await maybeBuild(activePlayer, players);
      }
      if (!completedTrade) {
        completedTrade = await maybeTrade(activePlayer, players);
      }
      if (!completedBuild) {
        completedBuild = await maybeBuild(activePlayer, players);
      }

      if (activePlayer.view.turn.phase === 'action' && !activePlayer.view.pendingPrompt) {
        const ended = await activePlayer.sendIntent({ type: 'endTurn' });
        await syncPlayers(players, ended.version);
        completedTurns += 1;
      }
    }

    expect(completedTurns).toBeGreaterThanOrEqual(1);
    expect(completedTrade).toBe(true);
    expect(completedBuild).toBe(true);

    await bobPage.reload();
    await expect(bobPage.getByTestId('share-url')).toContainText(`/room/${roomId}`);
    await expect(bobPage.getByTestId('prompt-banner')).toBeVisible();
  } finally {
    for (const player of players) {
      player.close();
    }
    await Promise.all([aliceContext.close(), bobContext.close(), caraContext.close()]);
  }
});
