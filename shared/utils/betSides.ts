const NUMBERS: Record<string, string> = {
  field_goals_made: 'baskets', field_goals_attempted: 'shots', three_pointers_made: 'threes', free_throws_made: 'free throws',
  faceoffs_won: 'faceoff wins', receptions: 'catches',
};
const PERIODS: Record<string, string> = {
  Q1: '1st quarter', Q2: '2nd quarter', Q3: '3rd quarter', Q4: '4th quarter', H1: '1st half', H2: '2nd half', OT: 'overtime',
  P1: '1st period', P2: '2nd period', P3: '3rd period',
};

/** "1st quarter threes" */
export function describeNumber(participant: any): string {
  const number = NUMBERS[participant.metric] ?? String(participant.metric).replace(/_/g, ' ');
  return [PERIODS[participant.time_period], number].filter(Boolean).join(' ');
}

/** Nobody can score half a point: over 24.5 is the same as "25 or more" */
export function describeGoal(side: string, line: unknown): string {
  const threshold = Number(line) || 0;
  if (threshold % 1 === 0) return side === 'over' ? `More than ${threshold}` : `Fewer than ${threshold}`;
  return side === 'over' ? `${Math.ceil(threshold)} or more` : `${Math.floor(threshold)} or fewer`;
}

/** Two different numbers against each other, such as rebounds against threes */
export const isMatchup = (config: any): boolean =>
  !!config?.participant_1 && !!config?.participant_2 && describeNumber(config.participant_1) !== describeNumber(config.participant_2);

/** What a scoreboard counts, in every sport */
export const SCORE_METRICS = ['points', 'goals', 'runs', 'score'];

/**
 * One team's score against the other's: who wins, or by how much, over the game or a part of it. No such pick is
 * made (docs/PRODUCT_OVERVIEW.md, "What this is"). The words and the settling below stay for old ones.
 */
export function isScoreAgainstScore(config: any): boolean {
  const [a, b] = [config?.participant_1, config?.participant_2];
  const isTeamScore = (p: any) => p?.subject_type === 'TEAM' && SCORE_METRICS.includes(p.metric);
  return isTeamScore(a) && isTeamScore(b) && String(a.subject_id) !== String(b.subject_id);
}

/** The picked side of a comparison in a few words: "Reaves free throws over Coward rebounds" */
export function describeComparison(config: any, side: string, name1: string, name2: string): string {
  const { participant_1: p1, participant_2: p2, spread } = config;
  const [own, rival] = side === 'participant_1' ? [name1, name2] : [name2, name1];
  if (isMatchup(config)) {
    const headStart = spread ? Math.floor(spread.value) : 0;
    const helped = spread?.direction === '+' ? 'participant_1' : 'participant_2';
    const [ownNumber, rivalNumber] = side === 'participant_1' ? [p1, p2] : [p2, p1];
    const start = headStart === 0 ? '' : side === helped ? ` (starts ${headStart} up)` : ` (${headStart} down at the start)`;
    return `${own} ${describeNumber(ownNumber)} over ${rival} ${describeNumber(rivalNumber)}${start}`;
  }
  if (!spread) return `${own} over ${rival}`;
  // "Magic by 15 or more", "Bucks win or stay within 14"
  const givesPoints = (spread.direction === '-') === (side === 'participant_1');
  return givesPoints ? `${own} by ${Math.floor(spread.value) + 1} or more` : `${own} win or stay within ${Math.floor(spread.value)}`;
}

/**
 * Get the labels for the two sides of a bet
 */
export function getBetSideLabels(bet: { betType: string; config?: any }, game: { homeTeam: string; awayTeam: string; metadata?: any }): { side1: { value: string; label: string }; side2: { value: string; label: string } } {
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
    
    // Two different numbers: say which one belongs to whom
    if (isMatchup(compConfig)) {
      const { direction, value } = compConfig.spread ?? { direction: '+', value: 0 };
      // The half point only decides a tie, and the question says who wins that
      const headStart = Math.floor(value);
      const label = (name: string, participant: any, helped: boolean) =>
        `${name}: ${describeNumber(participant)}${helped && headStart > 0 ? ` (starts ${headStart} up)` : ''}`;
      name1 = label(name1, participant1, direction === '+');
      name2 = label(name2, participant2, direction === '-');
    } else if (compConfig.spread?.direction === '-' && compConfig.spread.value % 1 === 0.5) {
      // "Will the Magic beat the Bucks by 15 or more?"
      const goal = compConfig.spread.value + 0.5;
      name1 = goal === 1 ? name1 : `${name1} by ${goal} or more`;
      name2 = goal === 1 ? name2 : `${name2} win or stay within ${goal - 1}`;
    } else if (compConfig.spread) {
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
    const { threshold } = config as any;
    return {
      side1: { value: 'over', label: describeGoal('over', threshold) },
      side2: { value: 'under', label: describeGoal('under', threshold) }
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
