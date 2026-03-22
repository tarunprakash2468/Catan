import type { ResourceCounts, ResourceType } from './types.js';
import { RESOURCE_TYPES } from './types.js';

export function emptyResourceCounts(): ResourceCounts {
  return {
    wood: 0,
    brick: 0,
    wool: 0,
    wheat: 0,
    ore: 0
  };
}

export function cloneResourceCounts(counts: ResourceCounts): ResourceCounts {
  return {
    wood: counts.wood,
    brick: counts.brick,
    wool: counts.wool,
    wheat: counts.wheat,
    ore: counts.ore
  };
}

export function resourceCountTotal(counts: ResourceCounts): number {
  return RESOURCE_TYPES.reduce((total, resource) => total + counts[resource], 0);
}

export function addResourceCounts(base: ResourceCounts, delta: Partial<ResourceCounts>): ResourceCounts {
  const next = cloneResourceCounts(base);
  for (const resource of RESOURCE_TYPES) {
    next[resource] += delta[resource] ?? 0;
  }
  return next;
}

export function subtractResourceCounts(base: ResourceCounts, delta: Partial<ResourceCounts>): ResourceCounts {
  const next = cloneResourceCounts(base);
  for (const resource of RESOURCE_TYPES) {
    next[resource] -= delta[resource] ?? 0;
  }
  return next;
}

export function canAfford(base: ResourceCounts, cost: Partial<ResourceCounts>): boolean {
  return RESOURCE_TYPES.every((resource) => base[resource] >= (cost[resource] ?? 0));
}

export function hasAnyResources(counts: ResourceCounts): boolean {
  return resourceCountTotal(counts) > 0;
}

export function fromResourceEntries(entries: Array<[ResourceType, number]>): ResourceCounts {
  const counts = emptyResourceCounts();
  for (const [resource, amount] of entries) {
    counts[resource] += amount;
  }
  return counts;
}

export function sameResourceTrade(offered: ResourceCounts, requested: ResourceCounts): boolean {
  return RESOURCE_TYPES.some((resource) => offered[resource] > 0 && requested[resource] > 0);
}

export function normalizeCounts(counts: Partial<ResourceCounts>): ResourceCounts {
  return {
    wood: counts.wood ?? 0,
    brick: counts.brick ?? 0,
    wool: counts.wool ?? 0,
    wheat: counts.wheat ?? 0,
    ore: counts.ore ?? 0
  };
}

export function listResources(counts: ResourceCounts): ResourceType[] {
  const resources: ResourceType[] = [];
  for (const resource of RESOURCE_TYPES) {
    for (let amount = 0; amount < counts[resource]; amount += 1) {
      resources.push(resource);
    }
  }
  return resources;
}
