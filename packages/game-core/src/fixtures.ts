import { createBoardState, getHexIdsInSpiral, type PortAssignment } from './board.js';
import { shuffleWithRng } from './rng.js';
import type { BoardState, DevelopmentCardType, ResourceType, SetupMode, TerrainType } from './types.js';

export const STANDARD_NUMBER_TOKENS = [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12] as const;

export const TERRAIN_DECK: TerrainType[] = [
  'forest',
  'forest',
  'forest',
  'forest',
  'pasture',
  'pasture',
  'pasture',
  'pasture',
  'fields',
  'fields',
  'fields',
  'fields',
  'hills',
  'hills',
  'hills',
  'mountains',
  'mountains',
  'mountains',
  'desert'
];

export const DEVELOPMENT_DECK: DevelopmentCardType[] = [
  'knight',
  'knight',
  'knight',
  'knight',
  'knight',
  'knight',
  'knight',
  'knight',
  'knight',
  'knight',
  'knight',
  'knight',
  'knight',
  'knight',
  'victoryPoint',
  'victoryPoint',
  'victoryPoint',
  'victoryPoint',
  'victoryPoint',
  'monopoly',
  'monopoly',
  'roadBuilding',
  'roadBuilding',
  'invention',
  'invention'
];

export const BASE_PORT_SEQUENCE: PortAssignment[] = [
  { resource: null, rate: 3 },
  { resource: 'brick', rate: 2 },
  { resource: 'wool', rate: 2 },
  { resource: null, rate: 3 },
  { resource: 'ore', rate: 2 },
  { resource: null, rate: 3 },
  { resource: 'wheat', rate: 2 },
  { resource: 'wood', rate: 2 },
  { resource: null, rate: 3 }
];

export const SEA_FRAME_PIECES: PortAssignment[][] = [
  [{ resource: null, rate: 3 }],
  [{ resource: 'brick', rate: 2 }, { resource: null, rate: 3 }],
  [{ resource: 'wool', rate: 2 }],
  [{ resource: 'ore', rate: 2 }, { resource: null, rate: 3 }],
  [{ resource: 'wood', rate: 2 }, { resource: null, rate: 3 }],
  [{ resource: 'wheat', rate: 2 }]
];

function flattenFramePieces(pieces: PortAssignment[][]): PortAssignment[] {
  return pieces.flat();
}

export function createVariableLayout(rngState: number): {
  board: BoardState;
  developmentDeck: DevelopmentCardType[];
  nextRngState: number;
  numberStartCorner: number;
  terrainAssignments: Record<string, TerrainType>;
} {
  const terrainShuffle = shuffleWithRng(TERRAIN_DECK, rngState);
  let nextRngState = terrainShuffle.nextState;
  const frameShuffle = shuffleWithRng(SEA_FRAME_PIECES, nextRngState);
  nextRngState = frameShuffle.nextState;
  const developmentShuffle = shuffleWithRng(DEVELOPMENT_DECK, nextRngState);
  nextRngState = developmentShuffle.nextState;
  const numberCorner = nextRngState % 6;
  nextRngState = (nextRngState * 1103515245 + 12345) >>> 0;
  const terrainAssignments: Record<string, TerrainType> = {};

  const orderedHexIds = createBoardStateAssignmentsOrder();
  orderedHexIds.forEach((hexId, index) => {
    terrainAssignments[hexId] = terrainShuffle.items[index];
  });

  const spiral = getHexIdsInSpiral(numberCorner);
  const numberAssignments: Record<string, number | null> = {};
  let tokenIndex = 0;
  for (const hexId of spiral) {
    if (terrainAssignments[hexId] === 'desert') {
      numberAssignments[hexId] = null;
      continue;
    }
    numberAssignments[hexId] = STANDARD_NUMBER_TOKENS[tokenIndex];
    tokenIndex += 1;
  }

  const board = createBoardState(terrainAssignments, numberAssignments, flattenFramePieces(frameShuffle.items));
  for (const hex of Object.values(board.hexes)) {
    hex.hasRobber = hex.terrain === 'desert';
  }

  return {
    board,
    developmentDeck: developmentShuffle.items,
    nextRngState,
    numberStartCorner: numberCorner,
    terrainAssignments
  };
}

export interface TutorialPlacement {
  playerId: string;
  settlements: string[];
  roads: string[];
}

export const FIXED_TUTORIAL_LAYOUT = {
  terrainAssignments: {
    'hex_0_-2': 'desert',
    'hex_-1_-1': 'hills',
    'hex_-2_0': 'forest',
    'hex_-2_1': 'fields',
    'hex_-2_2': 'hills',
    'hex_-1_2': 'mountains',
    'hex_0_2': 'fields',
    'hex_1_1': 'pasture',
    'hex_2_0': 'fields',
    'hex_2_-1': 'forest',
    'hex_2_-2': 'pasture',
    'hex_1_-2': 'fields',
    'hex_0_-1': 'pasture',
    'hex_-1_0': 'forest',
    'hex_-1_1': 'hills',
    'hex_0_1': 'mountains',
    'hex_1_0': 'forest',
    'hex_1_-1': 'mountains',
    'hex_0_0': 'pasture'
  } as Record<string, TerrainType>,
  numberAssignments: {
    'hex_0_-2': null,
    'hex_-1_-1': 6,
    'hex_-2_0': 10,
    'hex_-2_1': 2,
    'hex_-2_2': 6,
    'hex_-1_2': 3,
    'hex_0_2': 10,
    'hex_1_1': 8,
    'hex_2_0': 5,
    'hex_2_-1': 11,
    'hex_2_-2': 3,
    'hex_1_-2': 8,
    'hex_0_-1': 5,
    'hex_-1_0': 11,
    'hex_-1_1': 9,
    'hex_0_1': 4,
    'hex_1_0': 11,
    'hex_1_-1': 12,
    'hex_0_0': 9
  } as Record<string, number | null>,
  portAssignments: BASE_PORT_SEQUENCE,
  placements: [] as TutorialPlacement[]
};

export function createFixedTutorialBoard(): { board: BoardState; developmentDeck: DevelopmentCardType[] } {
  const board = createBoardState(
    FIXED_TUTORIAL_LAYOUT.terrainAssignments,
    FIXED_TUTORIAL_LAYOUT.numberAssignments,
    FIXED_TUTORIAL_LAYOUT.portAssignments
  );
  for (const hex of Object.values(board.hexes)) {
    hex.hasRobber = hex.terrain === 'desert';
  }
  return {
    board,
    developmentDeck: [...DEVELOPMENT_DECK]
  };
}

export function createBoardStateAssignmentsOrder(): string[] {
  return [
    'hex_0_-2',
    'hex_-1_-1',
    'hex_-2_0',
    'hex_-2_1',
    'hex_-2_2',
    'hex_-1_2',
    'hex_0_2',
    'hex_1_1',
    'hex_2_0',
    'hex_2_-1',
    'hex_2_-2',
    'hex_1_-2',
    'hex_0_-1',
    'hex_-1_0',
    'hex_-1_1',
    'hex_0_1',
    'hex_1_0',
    'hex_1_-1',
    'hex_0_0'
  ];
}

export function availableSeatColorsForSetupMode(setupMode: SetupMode, seatCount: 3 | 4): Array<'red' | 'blue' | 'white' | 'orange'> {
  const colors: Array<'red' | 'blue' | 'white' | 'orange'> = ['red', 'blue', 'white', 'orange'];
  if (setupMode === 'fixedTutorial') {
    return colors;
  }
  return colors.slice(0, seatCount);
}

export function createResourceBank(): Record<ResourceType, number> {
  return {
    wood: 19,
    brick: 19,
    wool: 19,
    wheat: 19,
    ore: 19
  };
}
