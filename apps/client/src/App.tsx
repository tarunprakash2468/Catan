import { useEffect, useMemo, useRef, useState } from 'react';
import { Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { io, type Socket } from 'socket.io-client';
import {
  RESOURCE_TYPES,
  SEAT_COLORS,
  type GameView,
  type PendingTrade,
  type PlayerIntent,
  type ResourceCounts,
  type ResourceType,
  type SeatColor
} from '@catan/game-core';

const socket = io({
  autoConnect: false
});

type Session = {
  playerId: string;
  secret: string;
};

type RoomBootstrapResponse = {
  roomId: string;
  playerId: string;
  secret: string;
  inviteUrl?: string;
  view: GameView;
};

type RoomSummary = {
  roomId: string;
  status: GameView['status'];
  seatCount: 3 | 4;
  setupMode: 'variable' | 'fixedTutorial';
  playerCount: number;
};

const emptyResourceCounts = (): ResourceCounts => ({
  wood: 0,
  brick: 0,
  wool: 0,
  wheat: 0,
  ore: 0
});

const storageKey = (roomId: string) => `catan:room:${roomId}:session`;

function saveSession(roomId: string, session: Session): void {
  localStorage.setItem(storageKey(roomId), JSON.stringify(session));
}

function loadSession(roomId: string): Session | null {
  const raw = localStorage.getItem(storageKey(roomId));
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as Session;
  } catch {
    return null;
  }
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({ message: 'Request failed.' }))) as { message?: string };
    throw new Error(payload.message ?? 'Request failed.');
  }
  return response.json() as Promise<T>;
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) {
    throw new Error('Not found.');
  }
  return response.json() as Promise<T>;
}

function App() {
  return (
    <Routes>
      <Route path="/" element={<LobbyPage />} />
      <Route path="/room/:roomId" element={<RoomPage />} />
    </Routes>
  );
}

function projectedTradeRate(view: GameView, playerId: string, resource: ResourceType): 2 | 3 | 4 {
  if (!view.board) {
    return 4;
  }
  let rate: 2 | 3 | 4 = 4;
  for (const [intersectionId, building] of Object.entries(view.board.buildings)) {
    if (building.playerId !== playerId) {
      continue;
    }
    const portId = view.board.intersections[intersectionId].portId;
    if (!portId) {
      continue;
    }
    const port = view.board.ports[portId];
    if (port.resource === null) {
      rate = Math.min(rate, 3) as 2 | 3 | 4;
    } else if (port.resource === resource) {
      rate = 2;
    }
  }
  return rate;
}

function LobbyPage() {
  const navigate = useNavigate();
  const [displayName, setDisplayName] = useState('');
  const [joinRoomId, setJoinRoomId] = useState('');
  const [seatCount, setSeatCount] = useState<3 | 4>(4);
  const [setupMode, setSetupMode] = useState<'variable' | 'fixedTutorial'>('variable');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function createRoom() {
    try {
      setLoading(true);
      setError('');
      const response = await postJson<RoomBootstrapResponse>('/api/rooms', {
        displayName,
        seatCount,
        setupMode
      });
      saveSession(response.roomId, {
        playerId: response.playerId,
        secret: response.secret
      });
      navigate(`/room/${response.roomId}`);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : 'Unable to create room.');
    } finally {
      setLoading(false);
    }
  }

  function goToRoom() {
    if (!joinRoomId.trim()) {
      setError('Enter a room ID to join.');
      return;
    }
    navigate(`/room/${joinRoomId.trim()}`);
  }

  return (
    <div className="shell lobby-shell">
      <div className="hero-card">
        <p className="eyebrow">CATAN Local Multiplayer</p>
        <h1>Host a browser game and invite 3-4 friends.</h1>
        <p className="hero-copy">
          Server-authoritative gameplay, shareable room URLs, reconnect tokens, SVG board rendering, and local-first hosting.
        </p>
        <div className="hero-grid">
          <section className="panel">
            <h2>Create room</h2>
            <label>
              Display name
              <input data-testid="create-display-name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="Tarun" />
            </label>
            <label>
              Player count
              <select data-testid="create-seat-count" value={seatCount} onChange={(event) => setSeatCount(Number(event.target.value) as 3 | 4)}>
                <option value={3}>3 players</option>
                <option value={4}>4 players</option>
              </select>
            </label>
            <label>
              Setup mode
              <select
                data-testid="create-setup-mode"
                value={setupMode}
                onChange={(event) => setSetupMode(event.target.value === 'fixedTutorial' ? 'fixedTutorial' : 'variable')}
              >
                <option value="variable">Variable setup</option>
                <option value="fixedTutorial" disabled={seatCount !== 4}>
                  Fixed tutorial preset
                </option>
              </select>
            </label>
            <button data-testid="create-room" disabled={loading || !displayName.trim()} onClick={createRoom}>
              {loading ? 'Creating…' : 'Create room'}
            </button>
          </section>

          <section className="panel">
            <h2>Join room</h2>
            <label>
              Room ID
              <input data-testid="join-room-id" value={joinRoomId} onChange={(event) => setJoinRoomId(event.target.value)} placeholder="ab12cd34" />
            </label>
            <button data-testid="go-to-room" disabled={!joinRoomId.trim()} onClick={goToRoom}>
              Go to room
            </button>
            <p className="muted">If you already have an invite link, opening it will take you straight to the room.</p>
          </section>
        </div>
        {error ? <p className="error-text">{error}</p> : null}
      </div>
    </div>
  );
}

function RoomPage() {
  const { roomId = '' } = useParams();
  const [summary, setSummary] = useState<RoomSummary | null>(null);
  const [view, setView] = useState<GameView | null>(null);
  const [session, setSession] = useState<Session | null>(() => loadSession(roomId));
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Loading room…');
  const [buildMode, setBuildMode] = useState<'road' | 'settlement' | 'city' | null>(null);
  const [offer, setOffer] = useState<ResourceCounts>(emptyResourceCounts);
  const [request, setRequest] = useState<ResourceCounts>(emptyResourceCounts);
  const [bankGive, setBankGive] = useState<ResourceType>('wood');
  const [bankReceive, setBankReceive] = useState<ResourceType>('brick');
  const [tradeResponder, setTradeResponder] = useState<string | null>(null);
  const [discardSelection, setDiscardSelection] = useState<ResourceCounts>(emptyResourceCounts);
  const [counterOffer, setCounterOffer] = useState<ResourceCounts>(emptyResourceCounts);
  const [counterRequest, setCounterRequest] = useState<ResourceCounts>(emptyResourceCounts);
  const identifyRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    getJson<RoomSummary>(`/api/rooms/${roomId}`)
      .then((nextSummary) => {
        if (!cancelled) {
          setSummary(nextSummary);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError('Room not found.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [roomId]);

  useEffect(() => {
    if (!session) {
      socket.disconnect();
      identifyRef.current = false;
      return;
    }
    if (identifyRef.current) {
      return;
    }
    socket.connect();
    socket.emit('identify', { roomId, playerId: session.playerId, secret: session.secret }, (response: { ok: boolean; message?: string; view?: GameView }) => {
      if (!response.ok) {
        setError(response.message ?? 'Failed to reconnect.');
        return;
      }
      identifyRef.current = true;
      if (response.view) {
        setView(response.view);
        setStatus('Connected');
      }
    });
    const handleUpdate = (payload: { view: GameView }) => {
      setView(payload.view);
      setStatus('Connected');
    };
    const handleError = (payload: { message: string }) => {
      setError(payload.message);
    };
    socket.on('room:update', handleUpdate);
    socket.on('room:error', handleError);
    return () => {
      socket.off('room:update', handleUpdate);
      socket.off('room:error', handleError);
      identifyRef.current = false;
    };
  }, [roomId, session]);

  const self = useMemo(() => view?.players.find((player) => player.id === session?.playerId), [session?.playerId, view?.players]);
  const shareUrl = view ? `${view.config.publicBaseUrl}/room/${view.roomId}` : `${window.location.origin}/room/${roomId}`;
  const seatColors = view?.config.seatCount === 3 ? (['red', 'blue', 'white'] as SeatColor[]) : ([...SEAT_COLORS] as SeatColor[]);
  const pendingTrade = view?.pendingTrade ?? null;
  const myTurn = Boolean(view && session && view.turn.activePlayerId === session.playerId);

  function sendIntent(intent: PlayerIntent) {
    if (!session) {
      return;
    }
    socket.emit('intent', { roomId, playerId: session.playerId, intent }, (response: { ok: boolean; error?: { message: string } }) => {
      if (!response.ok) {
        setError(response.error?.message ?? 'That action was rejected.');
      }
    });
  }

  async function joinRoom() {
    try {
      setError('');
      const response = await postJson<RoomBootstrapResponse>(`/api/rooms/${roomId}/join`, {
        displayName
      });
      const nextSession = {
        playerId: response.playerId,
        secret: response.secret
      };
      saveSession(roomId, nextSession);
      setSession(nextSession);
      setView(response.view);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : 'Unable to join room.');
    }
  }

  function updateCounts(setter: (value: ResourceCounts) => void, counts: ResourceCounts, resource: ResourceType, value: number) {
    setter({
      ...counts,
      [resource]: Math.max(0, value)
    });
  }

  function copyInvite() {
    navigator.clipboard.writeText(shareUrl).catch(() => undefined);
  }

  function activePromptText(): string {
    if (!view?.pendingPrompt) {
      return myTurn ? 'Your turn.' : 'Waiting for other players.';
    }
    switch (view.pendingPrompt.type) {
      case 'setupSettlement':
        return 'Place your starting settlement.';
      case 'setupRoad':
        return 'Place the adjacent starting road.';
      case 'discard':
        return view.pendingPrompt.playersToDiscard[session?.playerId ?? '']
          ? `Discard ${view.pendingPrompt.playersToDiscard[session?.playerId ?? '']} cards.`
          : 'Waiting for players to discard after a 7.';
      case 'moveRobber':
        return 'Move the robber to a new hex.';
      case 'robPlayer':
        return 'Choose a player to rob.';
      case 'roadBuilding':
        return `Place ${view.pendingPrompt.remaining} free road${view.pendingPrompt.remaining === 1 ? '' : 's'}.`;
      case 'monopoly':
        return 'Choose a resource for Monopoly.';
      case 'invention':
        return 'Choose 2 resources for Invention.';
      default:
        return 'Follow the current prompt.';
    }
  }

  function handleIntersectionClick(intersectionId: string) {
    if (!view) {
      return;
    }
    if (view.pendingPrompt?.type === 'setupSettlement' && session) {
      sendIntent({ type: 'buildSettlement', intersectionId });
      return;
    }
    if (buildMode === 'settlement') {
      sendIntent({ type: 'buildSettlement', intersectionId });
      setBuildMode(null);
      return;
    }
    if (buildMode === 'city') {
      sendIntent({ type: 'buildCity', intersectionId });
      setBuildMode(null);
    }
  }

  function handleEdgeClick(edgeId: string) {
    if (!view) {
      return;
    }
    if (view.pendingPrompt?.type === 'setupRoad' || view.pendingPrompt?.type === 'roadBuilding') {
      sendIntent({ type: 'buildRoad', edgeId });
      return;
    }
    if (buildMode === 'road') {
      sendIntent({ type: 'buildRoad', edgeId });
      setBuildMode(null);
    }
  }

  function handleHexClick(hexId: string) {
    if (view?.pendingPrompt?.type === 'moveRobber') {
      sendIntent({ type: 'moveRobber', hexId });
    }
  }

  function legalEdge(edgeId: string): boolean {
    return Boolean(view?.legalActions.roadEdgeIds.includes(edgeId));
  }

  function legalIntersection(intersectionId: string): boolean {
    return Boolean(
      view?.legalActions.settlementIntersectionIds.includes(intersectionId) ||
        view?.legalActions.cityIntersectionIds.includes(intersectionId)
    );
  }

  if (error && !summary) {
    return (
      <div className="shell">
        <div className="panel">
          <h1>Room unavailable</h1>
          <p>{error}</p>
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="shell room-shell">
        <div className="panel join-panel">
          <p className="eyebrow">Room {roomId}</p>
          <h1>Join room</h1>
          <p className="muted">
            {summary ? `${summary.playerCount}/${summary.seatCount} players have joined.` : 'Loading room summary…'}
          </p>
          <label>
            Display name
            <input data-testid="join-display-name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="Friend" />
          </label>
          <button data-testid="join-room" disabled={!displayName.trim()} onClick={joinRoom}>
            Join room
          </button>
          {error ? <p className="error-text">{error}</p> : null}
        </div>
      </div>
    );
  }

  if (!view) {
    return (
      <div className="shell">
        <div className="panel">
          <h1>Connecting…</h1>
          <p>{status}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="shell room-shell">
      <aside className="sidebar left-column">
        <section className="panel">
          <div className="row space-between">
            <div>
              <p className="eyebrow">Room {view.roomId}</p>
              <h2>{status}</h2>
            </div>
            <button data-testid="copy-invite" onClick={copyInvite}>Copy invite</button>
          </div>
          <p className="muted" data-testid="share-url">{shareUrl}</p>
          <div className="seat-grid">
            {seatColors.map((seatColor) => {
              const occupant = view.players.find((player) => player.seatColor === seatColor);
              const claimedBySelf = occupant?.id === session.playerId;
              return (
                <button
                  key={seatColor}
                  data-testid={`seat-${seatColor}`}
                  className={`seat-card seat-${seatColor} ${claimedBySelf ? 'active' : ''}`}
                  disabled={Boolean(occupant && !claimedBySelf) || view.status !== 'lobby'}
                  onClick={() => sendIntent({ type: 'claimSeat', seatColor })}
                >
                  <span>{seatColor}</span>
                  <strong>{occupant ? occupant.name : 'Open'}</strong>
                </button>
              );
            })}
          </div>
          <div className="row gap">
            <button data-testid="ready-toggle" disabled={!self?.seatColor || view.status !== 'lobby'} onClick={() => sendIntent({ type: 'setReady', ready: !self?.ready })}>
              {self?.ready ? 'Unready' : 'Ready'}
            </button>
            <button data-testid="start-game" disabled={view.status !== 'lobby'} onClick={() => sendIntent({ type: 'startGame' })}>
              Start game
            </button>
            {self?.seatColor ? (
              <button data-testid="release-seat" className="secondary" disabled={view.status !== 'lobby'} onClick={() => sendIntent({ type: 'releaseSeat' })}>
                Release seat
              </button>
            ) : null}
          </div>
          <p className="prompt-banner" data-testid="prompt-banner">{activePromptText()}</p>
        </section>

        <section className="panel">
          <h2>Hand</h2>
          <div className="resource-list">
            {RESOURCE_TYPES.map((resource) => (
              <div key={resource} className={`resource-chip resource-${resource}`}>
                <span>{resource}</span>
                <strong>{self?.resources?.[resource] ?? 0}</strong>
              </div>
            ))}
          </div>
          {view.pendingPrompt?.type === 'discard' && view.pendingPrompt.playersToDiscard[session.playerId] ? (
            <div className="stack gap">
              <p>Discard {view.pendingPrompt.playersToDiscard[session.playerId]} cards.</p>
              <ResourceCounterEditor counts={discardSelection} onChange={setDiscardSelection} limit={self?.resources ?? emptyResourceCounts()} />
              <button onClick={() => sendIntent({ type: 'submitDiscard', cards: discardSelection })}>Submit discard</button>
            </div>
          ) : null}
          <div className="stack gap">
            <label>
              Bank trade
              <div className="row gap">
                <select value={bankGive} onChange={(event) => setBankGive(event.target.value as ResourceType)}>
                  {RESOURCE_TYPES.map((resource) => (
                    <option key={resource} value={resource}>
                      Give {resource}
                    </option>
                  ))}
                </select>
                <select value={bankReceive} onChange={(event) => setBankReceive(event.target.value as ResourceType)}>
                  {RESOURCE_TYPES.map((resource) => (
                    <option key={resource} value={resource}>
                      Receive {resource}
                    </option>
                  ))}
                </select>
              </div>
            </label>
            <button
              disabled={!myTurn || !self?.resources}
              onClick={() => {
                const rate = projectedTradeRate(view, session.playerId, bankGive);
                sendIntent({ type: 'bankTrade', give: bankGive, receive: bankReceive, rate });
              }}
            >
              Trade with bank
            </button>
          </div>
        </section>

        <section className="panel">
          <h2>Development cards</h2>
          <div className="stack gap">
            {self?.developmentCards?.length ? (
              self.developmentCards.map((card) => (
                <div key={card.id} className="dev-card">
                  <span>{card.type}</span>
                  {card.type === 'victoryPoint' ? (
                    <span className="muted">Hidden until win</span>
                  ) : (
                    <button disabled={card.played || !myTurn} onClick={() => sendIntent({ type: 'playDevelopmentCard', cardId: card.id })}>
                      {card.played ? 'Played' : 'Play'}
                    </button>
                  )}
                </div>
              ))
            ) : (
              <p className="muted">No development cards.</p>
            )}
          </div>
          {view.pendingPrompt?.type === 'monopoly' && view.pendingPrompt.playerId === session.playerId ? (
            <div className="row wrap gap">
              {RESOURCE_TYPES.map((resource) => (
                <button key={resource} onClick={() => sendIntent({ type: 'chooseMonopoly', resource })}>
                  {resource}
                </button>
              ))}
            </div>
          ) : null}
          {view.pendingPrompt?.type === 'invention' && view.pendingPrompt.playerId === session.playerId ? (
            <div className="stack gap">
              <p>Choose 2 resources.</p>
              <button onClick={() => sendIntent({ type: 'chooseInvention', resources: ['wood', 'brick'] })}>Wood + Brick</button>
              <button onClick={() => sendIntent({ type: 'chooseInvention', resources: ['wool', 'wheat'] })}>Wool + Wheat</button>
              <button onClick={() => sendIntent({ type: 'chooseInvention', resources: ['ore', 'ore'] })}>Ore + Ore</button>
            </div>
          ) : null}
        </section>
      </aside>

      <main className="board-column">
        <section className="panel board-panel">
          <div className="row space-between">
            <div>
              <p className="eyebrow">Board</p>
              <h2>{view.turn.phase === 'preRoll' ? 'Production Phase' : view.turn.phase === 'action' ? 'Action Phase' : 'Setup'}</h2>
            </div>
            <div className="row gap">
              {myTurn && view.turn.phase === 'preRoll' ? <button data-testid="roll-dice" onClick={() => sendIntent({ type: 'rollDice' })}>Roll dice</button> : null}
              {myTurn && view.turn.phase === 'action' ? <button data-testid="end-turn" onClick={() => sendIntent({ type: 'endTurn' })}>End turn</button> : null}
              {myTurn && (self?.trueScore ?? 0) >= 10 ? <button data-testid="declare-victory" onClick={() => sendIntent({ type: 'declareVictory' })}>Declare victory</button> : null}
            </div>
          </div>
          <BoardSvg view={view} onEdgeClick={handleEdgeClick} onHexClick={handleHexClick} onIntersectionClick={handleIntersectionClick} legalEdge={legalEdge} legalIntersection={legalIntersection} />
          <div className="row gap wrap action-toolbar">
            <button disabled={!myTurn} className={buildMode === 'road' ? 'active-chip' : ''} onClick={() => setBuildMode((current) => current === 'road' ? null : 'road')}>
              Build road
            </button>
            <button disabled={!myTurn} className={buildMode === 'settlement' ? 'active-chip' : ''} onClick={() => setBuildMode((current) => current === 'settlement' ? null : 'settlement')}>
              Build settlement
            </button>
            <button disabled={!myTurn} className={buildMode === 'city' ? 'active-chip' : ''} onClick={() => setBuildMode((current) => current === 'city' ? null : 'city')}>
              Build city
            </button>
            <button disabled={!myTurn} onClick={() => sendIntent({ type: 'buyDevelopmentCard' })}>
              Buy development card
            </button>
          </div>
        </section>
      </main>

      <aside className="sidebar right-column">
        <section className="panel">
          <h2>Scoreboard</h2>
          <div className="stack gap">
            {view.players.map((player) => (
              <div key={player.id} className="score-row">
                <div>
                  <strong>{player.name}</strong>
                  <p className="muted">{player.seatColor ?? 'observer'}</p>
                </div>
                <div className="score-values">
                  <span>{player.visibleScore} VP</span>
                  <span>{player.resourceCount} cards</span>
                  <span>{player.developmentCardCount} dev</span>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="panel">
          <h2>Trade</h2>
          {myTurn ? (
            <div className="stack gap">
              <select value={tradeResponder ?? ''} onChange={(event) => setTradeResponder(event.target.value || null)}>
                <option value="">Offer to any player</option>
                {view.players
                  .filter((player) => player.id !== session.playerId)
                  .map((player) => (
                    <option key={player.id} value={player.id}>
                      {player.name}
                    </option>
                  ))}
              </select>
              <p className="muted">Offer</p>
              <ResourceCounterEditor counts={offer} onChange={setOffer} />
              <p className="muted">Request</p>
              <ResourceCounterEditor counts={request} onChange={setRequest} />
              <button onClick={() => sendIntent({ type: 'offerTrade', responderId: tradeResponder, offered: offer, requested: request })}>
                Send trade
              </button>
            </div>
          ) : null}
          {pendingTrade ? (
            <TradePanel
              pendingTrade={pendingTrade}
              selfId={session.playerId}
              playerNames={Object.fromEntries(view.players.map((player) => [player.id, player.name]))}
              counterOffer={counterOffer}
              counterRequest={counterRequest}
              setCounterOffer={setCounterOffer}
              setCounterRequest={setCounterRequest}
              onAccept={() => sendIntent({ type: 'respondTrade', offerId: pendingTrade.offer.id, response: 'accept' })}
              onReject={() => sendIntent({ type: 'respondTrade', offerId: pendingTrade.offer.id, response: 'reject' })}
              onCounter={() =>
                sendIntent({
                  type: 'respondTrade',
                  offerId: pendingTrade.offer.id,
                  response: 'counter',
                  offered: counterOffer,
                  requested: counterRequest
                })
              }
              onCancel={() => sendIntent({ type: 'cancelTrade' })}
            />
          ) : (
            <p className="muted">No active trade.</p>
          )}
        </section>

        <section className="panel">
          <h2>Event log</h2>
          <div className="event-log">
            {[...view.eventLog].reverse().map((entry) => (
              <div key={entry.version} className="event-item">
                <span className="muted">v{entry.version}</span>
                <p>{entry.message}</p>
              </div>
            ))}
          </div>
        </section>
      </aside>
    </div>
  );
}

function ResourceCounterEditor({
  counts,
  onChange,
  limit
}: {
  counts: ResourceCounts;
  onChange: (next: ResourceCounts) => void;
  limit?: ResourceCounts;
}) {
  return (
    <div className="resource-editor">
      {RESOURCE_TYPES.map((resource) => (
        <label key={resource}>
          {resource}
          <input
            type="number"
            min={0}
            max={limit ? limit[resource] : 19}
            value={counts[resource]}
            onChange={(event) =>
              onChange({
                ...counts,
                [resource]: Math.max(0, Math.min(limit ? limit[resource] : 19, Number(event.target.value)))
              })
            }
          />
        </label>
      ))}
    </div>
  );
}

function TradePanel({
  pendingTrade,
  selfId,
  playerNames,
  counterOffer,
  counterRequest,
  setCounterOffer,
  setCounterRequest,
  onAccept,
  onReject,
  onCounter,
  onCancel
}: {
  pendingTrade: PendingTrade;
  selfId: string;
  playerNames: Record<string, string>;
  counterOffer: ResourceCounts;
  counterRequest: ResourceCounts;
  setCounterOffer: (next: ResourceCounts) => void;
  setCounterRequest: (next: ResourceCounts) => void;
  onAccept: () => void;
  onReject: () => void;
  onCounter: () => void;
  onCancel: () => void;
}) {
  const isProposer = pendingTrade.offer.proposerId === selfId;
  return (
    <div className="stack gap">
      <p>
        <strong>{playerNames[pendingTrade.offer.proposerId]}</strong> offers cards.
      </p>
      <div className="trade-summary">
        <pre>{JSON.stringify(pendingTrade.offer.offered, null, 2)}</pre>
        <pre>{JSON.stringify(pendingTrade.offer.requested, null, 2)}</pre>
      </div>
      {isProposer ? (
        <button onClick={onCancel}>Cancel trade</button>
      ) : (
        <>
          <div className="row gap">
            <button onClick={onAccept}>Accept</button>
            <button className="secondary" onClick={onReject}>
              Reject
            </button>
          </div>
          <p className="muted">Counteroffer</p>
          <ResourceCounterEditor counts={counterOffer} onChange={setCounterOffer} />
          <ResourceCounterEditor counts={counterRequest} onChange={setCounterRequest} />
          <button onClick={onCounter}>Send counteroffer</button>
        </>
      )}
    </div>
  );
}

function BoardSvg({
  view,
  onHexClick,
  onEdgeClick,
  onIntersectionClick,
  legalEdge,
  legalIntersection
}: {
  view: GameView;
  onHexClick: (hexId: string) => void;
  onEdgeClick: (edgeId: string) => void;
  onIntersectionClick: (intersectionId: string) => void;
  legalEdge: (edgeId: string) => boolean;
  legalIntersection: (intersectionId: string) => boolean;
}) {
  if (!view.board) {
    return <div className="board-placeholder">Waiting for the game to start.</div>;
  }
  const scale = 56;
  const size = 48;
  const hexPoints = (cx: number, cy: number) =>
    Array.from({ length: 6 }, (_, index) => {
      const angle = ((60 * index - 30) * Math.PI) / 180;
      const x = cx + Math.cos(angle) * size;
      const y = cy + Math.sin(angle) * size;
      return `${x},${y}`;
    }).join(' ');

  const board = view.board;
  const hexes = Object.values(board.hexes);
  const intersections = Object.values(board.intersections);
  const edges = Object.values(board.edges);
  const width = 820;
  const height = 740;

  const terrainClass = (terrain: string) => `terrain terrain-${terrain}`;
  const seatClass = (seatColor: string | null | undefined) => (seatColor ? `seat-${seatColor}` : '');

  return (
    <svg className="board-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="CATAN board">
      <defs>
        <filter id="shadow" x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow dx="0" dy="6" stdDeviation="8" floodOpacity="0.18" />
        </filter>
      </defs>
      <rect x={0} y={0} width={width} height={height} rx={36} className="board-bg" />
      {hexes.map((hex) => {
        const cx = width / 2 + hex.x * scale;
        const cy = height / 2 + hex.y * scale;
        return (
          <g key={hex.id} className="hex-group" onClick={() => onHexClick(hex.id)}>
            <polygon points={hexPoints(cx, cy)} className={terrainClass(hex.terrain)} filter="url(#shadow)" />
            <text x={cx} y={cy - 8} className="hex-label">
              {hex.terrain}
            </text>
            {hex.numberToken ? <text x={cx} y={cy + 14} className={`hex-number ${hex.numberToken === 6 || hex.numberToken === 8 ? 'danger' : ''}`}>{hex.numberToken}</text> : null}
            {hex.hasRobber ? <circle cx={cx} cy={cy + 34} r={14} className="robber-token" /> : null}
          </g>
        );
      })}
      {edges.map((edge) => {
        const a = board.intersections[edge.intersectionIds[0]];
        const b = board.intersections[edge.intersectionIds[1]];
        const x1 = width / 2 + a.x * scale;
        const y1 = height / 2 + a.y * scale;
        const x2 = width / 2 + b.x * scale;
        const y2 = height / 2 + b.y * scale;
        const road = board.roads[edge.id];
        return (
          <g key={edge.id} onClick={() => onEdgeClick(edge.id)}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} className={`edge-hit ${legalEdge(edge.id) ? 'legal' : ''}`} />
            <line x1={x1} y1={y1} x2={x2} y2={y2} className={`edge-line ${road ? `road ${seatClass(view.players.find((player) => player.id === road.playerId)?.seatColor)}` : ''}`} />
          </g>
        );
      })}
      {intersections.map((intersection) => {
        const x = width / 2 + intersection.x * scale;
        const y = height / 2 + intersection.y * scale;
        const building = board.buildings[intersection.id];
        const owner = building ? view.players.find((player) => player.id === building.playerId) : null;
        return (
          <g key={intersection.id} onClick={() => onIntersectionClick(intersection.id)}>
            <circle cx={x} cy={y} r={legalIntersection(intersection.id) ? 16 : 10} className={`intersection ${legalIntersection(intersection.id) ? 'legal' : ''}`} />
            {building ? (
              building.type === 'city' ? (
                <rect x={x - 14} y={y - 14} width={28} height={28} rx={6} className={`building city ${seatClass(owner?.seatColor)}`} />
              ) : (
                <polygon points={`${x},${y - 16} ${x - 14},${y + 12} ${x + 14},${y + 12}`} className={`building settlement ${seatClass(owner?.seatColor)}`} />
              )
            ) : null}
            {intersection.portId ? <text x={x} y={y + 28} className="port-label">{board.ports[intersection.portId].resource ? `${board.ports[intersection.portId].rate}:1` : '3:1'}</text> : null}
          </g>
        );
      })}
    </svg>
  );
}

export default App;
