import type { World } from './World';
import { HopfWorld } from './hopf/HopfWorld';

/** Registry of available worlds. Select with ?world=name. */
export const worlds: Record<string, () => World> = {
  hopf: () => new HopfWorld(),
};

export function createWorld(name: string | null): World {
  return (worlds[name ?? ''] ?? worlds.hopf)();
}
