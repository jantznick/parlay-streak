import { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { Header } from '../../components/layout/Header';
import { Footer } from '../../components/layout/Footer';
import { BetModal } from '../../components/admin/BetModal';
import { formatResolvedBetText, getTodayDateString, getTimezoneOffset } from '../../utils/formatting';
import { ConfirmModal } from '../../components/common/ConfirmModal';
import { BetListItem } from '../../components/admin/BetListItem';
import { GameCard } from '../../components/admin/GameCard';
import { GameFilters } from '../../components/admin/GameFilters';
import { DailyBetsPanel } from '../../components/admin/DailyBetsPanel';
import { BetsNeedingReview } from '../../components/admin/BetsNeedingReview';
import { SettleByHandModal } from '../../components/admin/SettleByHandModal';
import type { Bet, Game, ReviewBet, SportConfig } from '../../interfaces';



export function BetManagement() {
  const { user, logout } = useAuth();
  const [selectedDate, setSelectedDate] = useState<string>(getTodayDateString());
  const [sportsConfig, setSportsConfig] = useState<SportConfig[]>([]);
  const [selectedSport, setSelectedSport] = useState<string>('basketball');
  const [selectedLeague, setSelectedLeague] = useState<string>('nba');
  const [games, setGames] = useState<Game[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedGame, setSelectedGame] = useState<Game | null>(null);
  const [rosterData, setRosterData] = useState<any>(null);
  const [loadingRoster, setLoadingRoster] = useState(false);
  const [expandedGames, setExpandedGames] = useState<Set<string>>(new Set());
  const [editingBet, setEditingBet] = useState<{ bet: Bet; game: Game } | null>(null);
  const [deletingBet, setDeletingBet] = useState<{ bet: Bet; game: Game } | null>(null);
  const [settlingBet, setSettlingBet] = useState<{ bet: Bet; game: Pick<Game, 'homeTeam' | 'awayTeam' | 'metadata'> } | null>(null);
  const [resolvingBet, setResolvingBet] = useState<string | null>(null);
  const [creatingMoneyline, setCreatingMoneyline] = useState<string | null>(null);
  const [reviewBets, setReviewBets] = useState<ReviewBet[]>([]);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Load sports configuration on mount
  useEffect(() => {
    const loadSports = async () => {
      try {
        const response = await api.getSupportedSports();
        if (response.success && response.data && typeof response.data === 'object' && 'sports' in response.data) {
          const sports = (response.data as { sports: SportConfig[] }).sports;
          setSportsConfig(sports);
          // Set default sport/league if available
          if (sports.length > 0 && sports[0].leagues.length > 0) {
            setSelectedSport(sports[0].sport);
            setSelectedLeague(sports[0].leagues[0].id);
          }
        }
      } catch (error: any) {
        console.error('Failed to load sports:', error);
      }
    };
    loadSports();
  }, []);

  // Reload the bets that need a look whenever the games on the page change
  useEffect(() => {
    api.getBetsNeedingReview()
      .then((response) => {
        if (response.success && response.data) {
          setReviewBets((response.data as { bets: ReviewBet[] }).bets);
        }
      })
      .catch((error) => console.error('Failed to load bets needing review:', error));
  }, [games]);

  // Update league when sport changes
  useEffect(() => {
    const sportConfig = sportsConfig.find(s => s.sport === selectedSport);
    if (sportConfig && sportConfig.leagues.length > 0) {
      // Check if current league is still valid for this sport
      const leagueExists = sportConfig.leagues.some(l => l.id === selectedLeague);
      if (!leagueExists) {
        setSelectedLeague(sportConfig.leagues[0].id);
      }
    }
  }, [selectedSport, sportsConfig, selectedLeague]);

  // Fetch games from ESPN API, store in DB, and return stored games
  // Memoized to prevent unnecessary re-renders and with request cancellation
  const fetchGames = useCallback(async (force: boolean = false) => {
    if (!selectedSport || !selectedLeague) {
      setError('Please select both sport and league');
      return;
    }

    // Cancel any in-flight request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    // Create new abort controller for this request
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setLoading(true);
    setError(null);
    
    try {
      const timezoneOffset = getTimezoneOffset();
      const response = await api.fetchGamesFromApi(
        selectedDate, 
        selectedSport, 
        selectedLeague, 
        force,
        timezoneOffset
      );
      
      // Check if request was aborted
      if (controller.signal.aborted) {
        return;
      }
      
      if (response.success && response.data && typeof response.data === 'object' && 'games' in response.data) {
        const gamesList = (response.data as { games: Game[] }).games;
        // Sort games by start time to ensure consistent ordering
        const sortedGames = [...gamesList].sort((a, b) => {
          const timeA = new Date(a.startTime).getTime();
          const timeB = new Date(b.startTime).getTime();
          return timeA - timeB;
        });
        setGames(sortedGames);
      } else {
        setGames([]);
      }
    } catch (error: any) {
      // Don't set error if request was aborted
      if (error.name !== 'AbortError' && !controller.signal.aborted) {
        setError(error.message || 'Failed to fetch games');
      }
    } finally {
      // Only update loading state if this is still the current request
      if (!controller.signal.aborted) {
        setLoading(false);
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    }
  }, [selectedDate, selectedSport, selectedLeague]);

  // Automatically fetch games when date, sport, or league changes
  useEffect(() => {
    // Only fetch if we have sports config loaded and both sport and league are selected
    if (sportsConfig.length > 0 && selectedSport && selectedLeague) {
      fetchGames(false);
    }
    
    // Cleanup: abort request on unmount or when dependencies change
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate, selectedLeague, sportsConfig.length]);

  // Handle create bets button click
  const handleCreateBets = async (game: Game) => {
    setLoadingRoster(true);
    setError(null);
    try {
      const response = await api.getGameRoster(game.id);
      if (response.success && response.data) {
        setRosterData(response.data);
        setSelectedGame(game);
      }
    } catch (error: any) {
      setError(error.message || 'Failed to load roster');
    } finally {
      setLoadingRoster(false);
    }
  };

  const handleBetCreated = async () => {
    // Refresh games to show updated bet count
    await fetchGames();
  };

  const handleCloseModal = () => {
    setSelectedGame(null);
    setRosterData(null);
  };

  const toggleGameExpanded = (gameId: string) => {
    setExpandedGames(prev => {
      const newSet = new Set(prev);
      if (newSet.has(gameId)) {
        newSet.delete(gameId);
      } else {
        newSet.add(gameId);
      }
      return newSet;
    });
  };

  const handleEditBet = async (bet: Bet, game: Game) => {
    // Load roster data if needed
    if (!rosterData || selectedGame?.id !== game.id) {
      setLoadingRoster(true);
      try {
        const response = await api.getGameRoster(game.id);
        if (response.success && response.data) {
          setRosterData(response.data);
          setEditingBet({ bet, game });
        }
      } catch (error: any) {
        setError(error.message || 'Failed to load roster');
      } finally {
        setLoadingRoster(false);
      }
    } else {
      setEditingBet({ bet, game });
    }
  };

  const handleBetUpdated = async () => {
    setEditingBet(null);
    await fetchGames();
  };

  const handleDeleteBet = (bet: Bet, game: Game) => {
    setDeletingBet({ bet, game });
  };

  const confirmDeleteBet = async () => {
    if (!deletingBet) return;

    try {
      const response = await api.deleteBet(deletingBet.bet.id);
      if (response.success) {
        setDeletingBet(null);
        await fetchGames();
      } else {
        setError(response.error?.message || 'Failed to delete pick');
      }
    } catch (error: any) {
      setError(error.message || 'Failed to delete pick');
    }
  };

  const handleResolveBet = async (bet: Bet) => {
    if (resolvingBet) return; // Prevent multiple simultaneous resolutions

    setResolvingBet(bet.id);
    setError(null);

    try {
      const response = await api.resolveBet(bet.id);
      if (response.success) {
        // Refresh games to show updated bet outcome
        await fetchGames();
      } else {
        // Extract detailed error message
        const errorCode = response.error?.code;
        const errorDetails = response.error as any; // Type assertion for additional error properties
        let errorMessage = response.error?.message || 'Failed to resolve pick';
        
        // Add more context for specific error codes
        if (errorCode === 'GAME_NOT_STARTED') {
          const timeUntilStart = errorDetails?.timeUntilStartMinutes;
          if (timeUntilStart !== undefined) {
            errorMessage = `Game has not started yet. ${timeUntilStart > 0 ? `Starts in ${timeUntilStart} minutes.` : 'Game is scheduled to start soon.'}`;
          }
        } else if (errorCode === 'ALREADY_RESOLVED') {
          errorMessage = `Pick is already resolved with outcome: ${errorDetails?.currentOutcome || 'unknown'}`;
        } else if (errorCode === 'GAME_INVALID_STATUS') {
          errorMessage = `Cannot resolve pick: Game is ${errorDetails?.gameStatus || 'in an invalid state'}`;
        } else if (errorCode === 'RESOLUTION_FAILED') {
          // Keep the detailed reason from the resolution function
          errorMessage = response.error?.message || 'Pick cannot be resolved at this time';
        } else if (errorCode === 'GAME_DATA_FETCH_FAILED') {
          errorMessage = `Failed to fetch game data: ${errorDetails?.details || 'Unable to retrieve latest game statistics'}`;
        }
        
        setError(errorMessage);
      }
    } catch (error: any) {
      setError(error.message || 'Failed to resolve pick');
    } finally {
      setResolvingBet(null);
    }
  };

  const handleQuickMoneyline = async (game: Game) => {
    if (creatingMoneyline) return; // Prevent multiple simultaneous creations

    setCreatingMoneyline(game.id);
    setError(null);

    try {
      // Extract team IDs from game metadata
      const metadata = (game as any).metadata;
      const apiData = metadata?.apiData;
      
      const homeTeamId = apiData?.teams?.home?.id;
      const awayTeamId = apiData?.teams?.away?.id;

      if (!homeTeamId || !awayTeamId) {
        setError('Game missing team IDs. Please refresh the game data first.');
        setCreatingMoneyline(null);
        return;
      }

      // Create moneyline bet config (home team vs away team, points, FULL_GAME)
      const moneylineConfig = {
        type: 'COMPARISON' as const,
        participant_1: {
          subject_type: 'TEAM' as const,
          subject_id: homeTeamId,
          subject_name: game.homeTeam,
          metric: 'points',
          time_period: 'FULL_GAME' as const
        },
        participant_2: {
          subject_type: 'TEAM' as const,
          subject_id: awayTeamId,
          subject_name: game.awayTeam,
          metric: 'points',
          time_period: 'FULL_GAME' as const
        },
        operator: 'GREATER_THAN' as const
      };

      const response = await api.createBet(game.id, 'COMPARISON', moneylineConfig);
      if (response.success) {
        // Refresh games to show the new bet
        await fetchGames();
      } else {
        setError(response.error?.message || 'Failed to create winner pick');
      }
    } catch (error: any) {
      setError(error.message || 'Failed to create winner pick');
    } finally {
      setCreatingMoneyline(null);
    }
  };

  const handleForceRefresh = async (gameId: string) => {
    // Force refresh a single game by re-fetching all games with force=true
    // This will bypass the cache and get fresh data from the API
    await fetchGames(true);
  };

  const handleMoveBetPriority = async (gameId: string, betId: string, direction: 'up' | 'down') => {
    const game = games.find(g => g.id === gameId);
    if (!game || !game.bets) return;

    const sortedBets = [...game.bets].sort((a, b) => a.priority - b.priority);
    const currentIndex = sortedBets.findIndex(b => b.id === betId);
    
    if (currentIndex === -1) return;
    if (direction === 'up' && currentIndex === 0) return;
    if (direction === 'down' && currentIndex === sortedBets.length - 1) return;

    const newIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
    
    // Optimistically update the UI first
    const updatedBets = [...sortedBets];
    [updatedBets[currentIndex], updatedBets[newIndex]] = [updatedBets[newIndex], updatedBets[currentIndex]];
    
    // Update priorities in the optimistic state
    const updatedBetsWithPriority = updatedBets.map((bet, index) => ({
      ...bet,
      priority: index + 1
    }));

    // Update local state immediately
    setGames(prevGames => 
      prevGames.map(g => 
        g.id === gameId 
          ? { ...g, bets: updatedBetsWithPriority }
          : g
      )
    );

    const betIds = updatedBets.map(b => b.id);

    // Then make the API call
    try {
      const response = await api.reorderBets(gameId, betIds);
      if (!response.success) {
        // Revert on error
        setGames(prevGames => 
          prevGames.map(g => 
            g.id === gameId 
              ? { ...g, bets: game.bets } // Revert to original
              : g
          )
        );
        setError(response.error?.message || 'Failed to reorder picks');
      }
    } catch (error: any) {
      // Revert on error
      setGames(prevGames => 
        prevGames.map(g => 
          g.id === gameId 
            ? { ...g, bets: game.bets } // Revert to original
            : g
        )
      );
      setError(error.message || 'Failed to reorder picks');
    }
  };


  return (
    <div className="min-h-screen bg-slate-950 flex flex-col">
      <Header title="Admin: Pick Management" />

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-8">
        <DailyBetsPanel selectedDate={selectedDate} onSelectDate={setSelectedDate} onChanged={() => fetchGames()} />

        {/* Date Selector, Sport/League Selectors & Fetch Button */}
        <GameFilters
          selectedDate={selectedDate}
          sportsConfig={sportsConfig}
          selectedSport={selectedSport}
          selectedLeague={selectedLeague}
          onDateChange={setSelectedDate}
          onSportChange={setSelectedSport}
          onLeagueChange={setSelectedLeague}
          onFetchGames={fetchGames}
          loading={loading}
          gamesCount={games.length}
        />

        {/* Error Message */}
        {error && (
          <div className="bg-red-900/20 border border-red-800 rounded-lg p-4 mb-6">
            <p className="text-red-400">{error}</p>
          </div>
        )}

        <BetsNeedingReview bets={reviewBets} onSettleByHand={(bet) => setSettlingBet({ bet, game: bet.game })} />

        {/* Games List */}
        <div className="space-y-4">
          <h2 className="text-lg sm:text-xl font-semibold text-white">
            Games ({games.length})
          </h2>

          {loading ? (
            <div className="bg-slate-900 rounded-lg p-6 sm:p-8 text-center">
              <div className="text-3xl sm:text-4xl mb-4">⏳</div>
              <p className="text-sm sm:text-base text-slate-400">Loading games...</p>
            </div>
          ) : games.length === 0 ? (
            <div className="bg-slate-900 rounded-lg p-6 sm:p-8 text-center">
              <div className="text-3xl sm:text-4xl mb-4">📅</div>
              <p className="text-sm sm:text-base text-slate-300 mb-2">No games loaded</p>
              <p className="text-xs sm:text-sm text-slate-500">
                Click "Fetch Games" to load games from ESPN API for the selected date
              </p>
            </div>
          ) : (
            <div className="grid gap-4">
              {games.map((game) => (
                <GameCard
                  key={game.id}
                  game={{ ...game, bets: game.bets || [] }}
                  isExpanded={expandedGames.has(game.id)}
                  onToggle={toggleGameExpanded}
                  onCreateBets={handleCreateBets}
                  onQuickMoneyline={handleQuickMoneyline}
                  onEditBet={handleEditBet}
                  onDeleteBet={handleDeleteBet}
                  onResolveBet={handleResolveBet}
                  onSettleByHand={(bet, game) => setSettlingBet({ bet, game })}
                  onMoveBetPriority={handleMoveBetPriority}
                  onForceRefresh={handleForceRefresh}
                  creatingMoneyline={creatingMoneyline}
                  loadingRoster={loadingRoster}
                  resolvingBet={resolvingBet}
                />
              ))}
            </div>
          )}
        </div>
      </main>

      {/* Bet Modal (Create or Edit) */}
      {selectedGame && (
        <BetModal
          game={selectedGame}
          rosterData={rosterData}
          onClose={handleCloseModal}
          onBetCreated={handleBetCreated}
        />
      )}

      {editingBet && (
        <BetModal
          bet={editingBet.bet}
          game={editingBet.game}
          rosterData={rosterData}
          onClose={() => setEditingBet(null)}
          onBetUpdated={handleBetUpdated}
        />
      )}

      {settlingBet && (
        <SettleByHandModal
          bet={settlingBet.bet}
          game={settlingBet.game}
          onClose={() => setSettlingBet(null)}
          onSettled={() => {
            setSettlingBet(null);
            fetchGames();
          }}
        />
      )}

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        isOpen={!!deletingBet}
        title="Delete Pick"
        message={
          deletingBet?.bet.source === 'auto'
            ? "Delete this pick? The app will not make it again. Players' choices on it are deleted too."
            : "Are you sure you want to delete this pick? Players' choices on it are deleted too."
        }
        confirmText="Delete"
        cancelText="Cancel"
        variant="danger"
        onConfirm={confirmDeleteBet}
        onCancel={() => setDeletingBet(null)}
      >
        {deletingBet && (
          <div className="bg-slate-800 rounded p-3">
            <p className="text-white font-medium">{deletingBet.bet.displayText}</p>
            <p className="text-slate-400 text-sm mt-1">
              {deletingBet.game.awayTeam} @ {deletingBet.game.homeTeam}
            </p>
          </div>
        )}
      </ConfirmModal>
      <Footer />
    </div>
  );
}

