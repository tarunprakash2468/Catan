import { mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DomainEvent, GameState } from '@catan/game-core';

export interface StoredSession {
  roomId: string;
  playerId: string;
  secret: string;
  name: string;
}

export class RoomRepository {
  private readonly database: DatabaseSync;

  constructor(private readonly sqlitePath: string) {
    const folder = dirname(sqlitePath);
    if (!existsSync(folder)) {
      mkdirSync(folder, { recursive: true });
    }
    this.database = new DatabaseSync(sqlitePath);
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS rooms (
        room_id TEXT PRIMARY KEY,
        snapshot_json TEXT NOT NULL,
        version INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS room_events (
        room_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        event_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (room_id, version)
      );

      CREATE TABLE IF NOT EXISTS sessions (
        room_id TEXT NOT NULL,
        player_id TEXT NOT NULL,
        secret TEXT NOT NULL,
        name TEXT NOT NULL,
        PRIMARY KEY (room_id, player_id)
      );
    `);
  }

  loadRoom(roomId: string): GameState | null {
    const statement = this.database.prepare('SELECT snapshot_json FROM rooms WHERE room_id = ?');
    const row = statement.get(roomId) as { snapshot_json: string } | undefined;
    if (!row) {
      return null;
    }
    return JSON.parse(row.snapshot_json) as GameState;
  }

  saveRoom(state: GameState, events: DomainEvent[]): void {
    const insertRoom = this.database.prepare(`
      INSERT INTO rooms (room_id, snapshot_json, version, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(room_id) DO UPDATE SET
        snapshot_json = excluded.snapshot_json,
        version = excluded.version,
        updated_at = excluded.updated_at
    `);
    const insertEvent = this.database.prepare(`
      INSERT OR REPLACE INTO room_events (room_id, version, event_json, created_at)
      VALUES (?, ?, ?, ?)
    `);

    const now = new Date().toISOString();
    this.database.exec('BEGIN');
    try {
      insertRoom.run(state.roomId, JSON.stringify(state), state.version, now);
      for (const event of events) {
        insertEvent.run(state.roomId, event.version, JSON.stringify(event), now);
      }
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  saveSession(session: StoredSession): void {
    const statement = this.database.prepare(`
      INSERT INTO sessions (room_id, player_id, secret, name)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(room_id, player_id) DO UPDATE SET
        secret = excluded.secret,
        name = excluded.name
    `);
    statement.run(session.roomId, session.playerId, session.secret, session.name);
  }

  loadSession(roomId: string, playerId: string): StoredSession | null {
    const statement = this.database.prepare(`
      SELECT room_id, player_id, secret, name
      FROM sessions
      WHERE room_id = ? AND player_id = ?
    `);
    const row = statement.get(roomId, playerId) as StoredSession | undefined;
    return row ?? null;
  }

  roomExists(roomId: string): boolean {
    const statement = this.database.prepare('SELECT room_id FROM rooms WHERE room_id = ?');
    return Boolean(statement.get(roomId));
  }
}

