const MODULUS = 0x100000000;
const MULTIPLIER = 1664525;
const INCREMENT = 1013904223;

export function hashSeed(seed: string): number {
  let value = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    value ^= seed.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

export function nextRngState(current: number): number {
  return (Math.imul(current, MULTIPLIER) + INCREMENT) >>> 0;
}

export function nextRandomFloat(current: number): { value: number; nextState: number } {
  const nextState = nextRngState(current);
  return {
    nextState,
    value: nextState / MODULUS
  };
}

export function nextRandomInt(current: number, maxExclusive: number): { value: number; nextState: number } {
  const { value, nextState } = nextRandomFloat(current);
  return {
    nextState,
    value: Math.floor(value * maxExclusive)
  };
}

export function shuffleWithRng<T>(input: readonly T[], rngState: number): { items: T[]; nextState: number } {
  const items = [...input];
  let nextState = rngState;
  for (let index = items.length - 1; index > 0; index -= 1) {
    const draw = nextRandomInt(nextState, index + 1);
    nextState = draw.nextState;
    const swapIndex = draw.value;
    [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
  }
  return { items, nextState };
}

export function drawManyInts(rngState: number, count: number, maxExclusive: number): { values: number[]; nextState: number } {
  const values: number[] = [];
  let nextState = rngState;
  for (let index = 0; index < count; index += 1) {
    const draw = nextRandomInt(nextState, maxExclusive);
    values.push(draw.value);
    nextState = draw.nextState;
  }
  return { values, nextState };
}
