import type { Bet, Game } from '../interfaces';

/**
 * Get the labels for the two sides of a bet
 */
export function getBetSideLabels(bet: Bet, game: Pick<Game, 'homeTeam' | 'awayTeam' | 'metadata'>): { side1: { value: string; label: string }; side2: { value: string; label: string } } {
  const config = bet.config;
  
  if (!config) {
    // Fallback if config is missing
    return {
      side1: { value: 'participant_1', label: 'Side 1' },
      side2: { value: 'participant_2', label: 'Side 2' }
    };
  }

  if (bet.betType === 'COMPARISON') {
    const compConfig = config as any;
    const participant1 = compConfig.participant_1;
    const participant2 = compConfig.participant_2;
    
    // Get participant names
    let name1 = participant1?.subject_name || 'Participant 1';
    let name2 = participant2?.subject_name || 'Participant 2';
    
    // If it's a team and we have the team names from the game, use those
    if (participant1?.subject_type === 'TEAM') {
      const metadata = game.metadata;
      const apiData = metadata?.apiData;
      if (apiData?.teams?.home?.id === participant1.subject_id) {
        name1 = game.homeTeam;
      } else if (apiData?.teams?.away?.id === participant1.subject_id) {
        name1 = game.awayTeam;
      }
    }
    
    if (participant2?.subject_type === 'TEAM') {
      const metadata = game.metadata;
      const apiData = metadata?.apiData;
      if (apiData?.teams?.home?.id === participant2.subject_id) {
        name2 = game.homeTeam;
      } else if (apiData?.teams?.away?.id === participant2.subject_id) {
        name2 = game.awayTeam;
      }
    }
    
    // Handle spread
    if (compConfig.spread) {
      const spreadValue = compConfig.spread.value;
      const spreadDir = compConfig.spread.direction;
      if (spreadDir === '+') {
        name1 = `${name1} +${spreadValue}`;
        name2 = `${name2} -${spreadValue}`;
      } else {
        name1 = `${name1} -${spreadValue}`;
        name2 = `${name2} +${spreadValue}`;
      }
    }
    
    return {
      side1: { value: 'participant_1', label: name1 },
      side2: { value: 'participant_2', label: name2 }
    };
  } else if (bet.betType === 'THRESHOLD') {
    const threshConfig = config as any;
    const threshold = threshConfig.threshold || 0;
    const participant = threshConfig.participant;
    const participantName = participant?.subject_name || 'Player';
    
    return {
      side1: { value: 'over', label: `OVER ${threshold}` },
      side2: { value: 'under', label: `UNDER ${threshold}` }
    };
  } else if (bet.betType === 'EVENT') {
    return {
      side1: { value: 'yes', label: 'YES' },
      side2: { value: 'no', label: 'NO' }
    };
  }
  
  // Fallback
  return {
    side1: { value: 'participant_1', label: 'Side 1' },
    side2: { value: 'participant_2', label: 'Side 2' }
  };
}

/** Every result an admin can give a bet */
export function getHandResults(bet: Bet, game: Pick<Game, 'homeTeam' | 'awayTeam' | 'metadata'>) {
  const { side1, side2 } = getBetSideLabels(bet, game);
  return [
    { value: side1.value, label: `${side1.label} won` },
    { value: side2.value, label: `${side2.label} won` },
    { value: 'push', label: 'Push: exactly on the line' },
    { value: 'void', label: 'Void: the bet does not count' },
  ];
}

/** Short form, for a sentence */
export function formatHandResult(bet: Bet, game: Pick<Game, 'homeTeam' | 'awayTeam' | 'metadata'>, result: string): string {
  const label = getHandResults(bet, game).find((option) => option.value === result)?.label ?? result;
  return label.split(':')[0];
}
