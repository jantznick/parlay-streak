import type { SportConfig } from '../../types/sports';
import { BASKETBALL_CONFIG } from './basketball';
import { HOCKEY_CONFIG } from './hockey';

export const SPORT_CONFIGS: Record<string, SportConfig> = {
  basketball: BASKETBALL_CONFIG,
  hockey: HOCKEY_CONFIG,
};
