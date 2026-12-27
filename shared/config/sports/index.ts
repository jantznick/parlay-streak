import type { SportConfig } from '../../types/sports';
import { BASKETBALL_CONFIG } from './basketball';
import { MENS_COLLEGE_CONFIG, WOMENS_COLLEGE_CONFIG } from './collegeBasketball';
import { FOOTBALL_CONFIG } from './football';
import { HOCKEY_CONFIG } from './hockey';

/** Per sport. A league with rules of its own is found by its name instead. */
export const SPORT_CONFIGS: Record<string, SportConfig> = {
  basketball: BASKETBALL_CONFIG,
  football: FOOTBALL_CONFIG,
  hockey: HOCKEY_CONFIG,
  'mens-college-basketball': MENS_COLLEGE_CONFIG,
  'womens-college-basketball': WOMENS_COLLEGE_CONFIG,
};
