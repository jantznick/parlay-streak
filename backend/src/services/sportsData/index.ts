import { EspnSource } from './espn';
import type { SportsDataSource } from './types';

export * from './types';

/** To change provider: add its class here and set SPORTS_DATA_SOURCE. */
const SOURCES: Record<string, () => SportsDataSource> = {
  espn: () => new EspnSource(),
};

function createSource(name: string): SportsDataSource {
  const create = SOURCES[name];
  if (!create) throw new Error(`Unknown SPORTS_DATA_SOURCE "${name}". Known: ${Object.keys(SOURCES).join(', ')}`);
  return create();
}

export const sportsData: SportsDataSource = createSource(process.env.SPORTS_DATA_SOURCE || 'espn');
