import type { BoardState, EdgeState, HexState, IntersectionState, PortState, ResourceType, TerrainType } from './types.js';

interface Topology {
  orderedHexIds: string[];
  hexes: Record<string, Omit<HexState, 'terrain' | 'numberToken' | 'hasRobber'>>;
  intersections: Record<string, IntersectionState>;
  edges: Record<string, EdgeState>;
  orderedCoastalEdgeIds: string[];
  portSlotEdgeIds: string[];
}

export interface PortAssignment {
  resource: ResourceType | null;
  rate: 2 | 3;
}

const SQRT3 = Math.sqrt(3);
const CORNER_ANGLES = [-30, 30, 90, 150, 210, 270];

function axialToPixel(q: number, r: number): { x: number; y: number } {
  return {
    x: SQRT3 * (q + r / 2),
    y: 1.5 * r
  };
}

function roundCoordinate(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function coordinateKey(x: number, y: number): string {
  return `${roundCoordinate(x)}:${roundCoordinate(y)}`;
}

function edgeKey(a: string, b: string): string {
  return [a, b].sort().join('__');
}

function ring(radius: number): Array<{ q: number; r: number }> {
  if (radius === 0) {
    return [{ q: 0, r: 0 }];
  }
  if (radius === 1) {
    return [
      { q: 0, r: -1 },
      { q: -1, r: 0 },
      { q: -1, r: 1 },
      { q: 0, r: 1 },
      { q: 1, r: 0 },
      { q: 1, r: -1 }
    ];
  }
  return [
    { q: 0, r: -2 },
    { q: -1, r: -1 },
    { q: -2, r: 0 },
    { q: -2, r: 1 },
    { q: -2, r: 2 },
    { q: -1, r: 2 },
    { q: 0, r: 2 },
    { q: 1, r: 1 },
    { q: 2, r: 0 },
    { q: 2, r: -1 },
    { q: 2, r: -2 },
    { q: 1, r: -2 }
  ];
}

function rotate<T>(items: readonly T[], by: number): T[] {
  const normalized = ((by % items.length) + items.length) % items.length;
  return [...items.slice(normalized), ...items.slice(0, normalized)];
}

function buildTopology(): Topology {
  const orderedCoords = [...ring(2), ...ring(1), { q: 0, r: 0 }];
  const intersectionsByKey = new Map<string, IntersectionState>();
  const edgesByKey = new Map<string, EdgeState>();
  const hexes: Record<string, Omit<HexState, 'terrain' | 'numberToken' | 'hasRobber'>> = {};

  for (const coordinate of orderedCoords) {
    const center = axialToPixel(coordinate.q, coordinate.r);
    const hexId = `hex_${coordinate.q}_${coordinate.r}`;
    const intersectionIds: string[] = [];
    const edgeIds: string[] = [];

    for (let cornerIndex = 0; cornerIndex < 6; cornerIndex += 1) {
      const radians = (Math.PI / 180) * CORNER_ANGLES[cornerIndex];
      const x = center.x + Math.cos(radians);
      const y = center.y + Math.sin(radians);
      const key = coordinateKey(x, y);
      if (!intersectionsByKey.has(key)) {
        intersectionsByKey.set(key, {
          id: `i_${key.replace(':', '_').replace('.', 'p').replace('-', 'm')}`,
          x: roundCoordinate(x),
          y: roundCoordinate(y),
          adjacentHexIds: [],
          adjacentEdgeIds: [],
          onCoast: false,
          portId: null
        });
      }
      const intersection = intersectionsByKey.get(key)!;
      if (!intersection.adjacentHexIds.includes(hexId)) {
        intersection.adjacentHexIds.push(hexId);
      }
      intersectionIds.push(intersection.id);
    }

    for (let cornerIndex = 0; cornerIndex < 6; cornerIndex += 1) {
      const a = intersectionIds[cornerIndex];
      const b = intersectionIds[(cornerIndex + 1) % 6];
      const key = edgeKey(a, b);
      if (!edgesByKey.has(key)) {
        edgesByKey.set(key, {
          id: `e_${key.replaceAll('__', '_')}`,
          intersectionIds: [a, b],
          adjacentHexIds: [],
          onCoast: false
        });
      }
      const edge = edgesByKey.get(key)!;
      if (!edge.adjacentHexIds.includes(hexId)) {
        edge.adjacentHexIds.push(hexId);
      }
      edgeIds.push(edge.id);
    }

    hexes[hexId] = {
      id: hexId,
      q: coordinate.q,
      r: coordinate.r,
      x: roundCoordinate(center.x),
      y: roundCoordinate(center.y),
      intersectionIds,
      edgeIds
    };
  }

  const intersections = Object.fromEntries([...intersectionsByKey.values()].map((intersection) => [intersection.id, intersection]));
  const edges = Object.fromEntries([...edgesByKey.values()].map((edge) => [edge.id, edge]));

  for (const edge of Object.values(edges)) {
    const [a, b] = edge.intersectionIds;
    intersections[a].adjacentEdgeIds.push(edge.id);
    intersections[b].adjacentEdgeIds.push(edge.id);
    edge.onCoast = edge.adjacentHexIds.length === 1;
    if (edge.onCoast) {
      intersections[a].onCoast = true;
      intersections[b].onCoast = true;
    }
  }

  const orderedCoastalEdgeIds = Object.values(edges)
    .filter((edge) => edge.onCoast)
    .sort((left, right) => {
      const leftMidpoint = midpointForEdge(left, intersections);
      const rightMidpoint = midpointForEdge(right, intersections);
      const leftAngle = Math.atan2(leftMidpoint.y, leftMidpoint.x);
      const rightAngle = Math.atan2(rightMidpoint.y, rightMidpoint.x);
      if (leftAngle !== rightAngle) {
        return leftAngle - rightAngle;
      }
      if (leftMidpoint.y !== rightMidpoint.y) {
        return leftMidpoint.y - rightMidpoint.y;
      }
      return leftMidpoint.x - rightMidpoint.x;
    })
    .map((edge) => edge.id);

  const portSlotIndices = [0, 3, 7, 10, 13, 17, 20, 23, 27];
  const portSlotEdgeIds = portSlotIndices.map((index) => orderedCoastalEdgeIds[index]);

  return {
    orderedHexIds: orderedCoords.map((coordinate) => `hex_${coordinate.q}_${coordinate.r}`),
    hexes,
    intersections,
    edges,
    orderedCoastalEdgeIds,
    portSlotEdgeIds
  };
}

function midpointForEdge(edge: EdgeState, intersections: Record<string, IntersectionState>): { x: number; y: number } {
  const [a, b] = edge.intersectionIds;
  return {
    x: roundCoordinate((intersections[a].x + intersections[b].x) / 2),
    y: roundCoordinate((intersections[a].y + intersections[b].y) / 2)
  };
}

const TOPOLOGY = buildTopology();

export function getHexIdsInSpiral(startCornerIndex: number): string[] {
  const outer = rotate(ring(2), startCornerIndex * 2).map((coordinate) => `hex_${coordinate.q}_${coordinate.r}`);
  const inner = rotate(ring(1), startCornerIndex).map((coordinate) => `hex_${coordinate.q}_${coordinate.r}`);
  return [...outer, ...inner, 'hex_0_0'];
}

export function createBoardState(
  terrainAssignments: Record<string, TerrainType>,
  numberAssignments: Record<string, number | null>,
  portAssignments: PortAssignment[]
): BoardState {
  const ports: Record<string, PortState> = {};
  const intersections = structuredClone(TOPOLOGY.intersections);
  const edges = structuredClone(TOPOLOGY.edges);
  const hexes: Record<string, HexState> = {};

  for (const hexId of TOPOLOGY.orderedHexIds) {
    const baseHex = TOPOLOGY.hexes[hexId];
    hexes[hexId] = {
      ...baseHex,
      terrain: terrainAssignments[hexId],
      numberToken: numberAssignments[hexId] ?? null,
      hasRobber: false
    };
  }

  for (let index = 0; index < TOPOLOGY.portSlotEdgeIds.length; index += 1) {
    const edgeId = TOPOLOGY.portSlotEdgeIds[index];
    const assignment = portAssignments[index];
    const edge = edges[edgeId];
    const portId = `port_${index + 1}`;
    ports[portId] = {
      id: portId,
      edgeId,
      intersectionIds: edge.intersectionIds,
      rate: assignment.rate,
      resource: assignment.resource
    };
    intersections[edge.intersectionIds[0]].portId = portId;
    intersections[edge.intersectionIds[1]].portId = portId;
  }

  return {
    hexes,
    intersections,
    edges,
    ports,
    roads: {},
    buildings: {},
    orderedHexIds: [...TOPOLOGY.orderedHexIds],
    orderedCoastalEdgeIds: [...TOPOLOGY.orderedCoastalEdgeIds],
    portSlotEdgeIds: [...TOPOLOGY.portSlotEdgeIds]
  };
}

export function getBoardTopology(): Topology {
  return structuredClone(TOPOLOGY);
}
