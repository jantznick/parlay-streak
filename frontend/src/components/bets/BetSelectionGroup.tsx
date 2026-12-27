import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BetSelectionCard } from './BetSelectionCard';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useParlay } from '../../context/ParlayContext';
import { useBets } from '../../context/BetsContext';
import { ConfirmModal } from '../common/ConfirmModal';
import { hasGameStarted } from '@shared/utils/game';
import { useNow } from '../../hooks/useNow';
import { getBetSideLabels } from '../../utils/betSides';
import type { BetSelectionGroupProps } from '../../interfaces';

export function BetSelectionGroup({ bet, game }: BetSelectionGroupProps) {
  const { user } = useAuth();
  const { activeParlay, setActiveParlay, isParlayBuilderOpen, setIsParlayBuilderOpen, refreshActiveParlay } = useParlay();
  const { triggerRefresh, myPicks } = useBets();
  const now = useNow();
  const [selectedSide, setSelectedSide] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showNewParlayWarning, setShowNewParlayWarning] = useState(false);

  const sideLabels = getBetSideLabels(bet, game);
  const gameStarted = hasGameStarted(game, now);
  const mine = myPicks.filter((pick) => pick.betId === bet.id);
  const single = mine.find((pick) => pick.parlayId === null);
  const building = isParlayBuilderOpen ? activeParlay : null;
  const inBuilder = building?.selections.find((pick) => pick.bet.id === bet.id);
  // A new tap, or else what was picked before
  const shownSide = selectedSide ?? single?.side ?? inBuilder?.selectedSide ?? mine[0]?.side ?? null;
  // A saved single pick keeps its side: to change it, remove it in My Picks
  const disabled = gameStarted || loading || !user || !!single;
  const sideForParlay = selectedSide ?? single?.side;
  const canParlay = !gameStarted && !loading && !!sideForParlay && !inBuilder;

  const handleCardClick = (side: string) => {
    if (disabled) return;
    setSelectedSide(side);
    setError(null);
  };

  const handleSave = async () => {
    if (!selectedSide || disabled) return;

    setLoading(true);
    setError(null);

    try {
      const response = await api.selectBet(bet.id, selectedSide);
      if (response.success) {
        setSelectedSide(null);
        triggerRefresh(); // Auto-refresh My Bets section
      } else {
        setError(response.error?.message || 'Failed to save your pick');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to save your pick');
    } finally {
      setLoading(false);
    }
  };

  const performStartParlay = async () => {
    if (!sideForParlay || !canParlay) return;

    setLoading(true);
    setError(null);

    try {
      // If builder is closed but activeParlay is still set, clear it first
      if (activeParlay && !isParlayBuilderOpen) {
        setActiveParlay(null);
      }

      // If there's an existing active parlay with 1 bet, convert it back to a single bet first
      if (activeParlay && activeParlay.betCount === 1 && isParlayBuilderOpen) {
        try {
          await api.deleteParlay(activeParlay.id);
        } catch (err) {
          console.error('Error converting old parlay to single bet:', err);
        }
      }

      const response = await api.startParlay(bet.id, sideForParlay, single?.selectionId);
      if (response.success && response.data) {
        const data = response.data as { parlay?: any };
        if (data.parlay) {
          setActiveParlay(data.parlay);
          setIsParlayBuilderOpen(true);
          setSelectedSide(null);
          triggerRefresh();
        } else {
          setError('Failed to start parlay');
        }
      } else {
        const errorMsg = response.error?.message || 'Failed to start parlay';
        if (errorMsg.includes('already in a parlay')) {
          setError('This pick is already in a parlay. Please remove it from the parlay first.');
        } else {
          setError(errorMsg);
        }
      }
    } catch (err: any) {
      if (err.message?.includes('already in a parlay')) {
        setError('This pick is already in a parlay. Please remove it from the parlay first.');
      } else {
        setError(err.message || 'Failed to start parlay');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleStartParlay = () => {
    if (!canParlay) return;

    // If there's an active parlay AND the builder is open, show warning modal
    if (activeParlay && isParlayBuilderOpen) {
      setShowNewParlayWarning(true);
    } else {
      performStartParlay();
    }
  };

  const handleAddToParlay = async () => {
    if (!sideForParlay || !canParlay) return;

    // If builder is not open, start a new parlay instead
    if (!isParlayBuilderOpen || !activeParlay) {
      handleStartParlay();
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const response = await api.addSelectionToParlay(activeParlay.id, bet.id, sideForParlay, single?.selectionId);
      if (response.success && response.data) {
        const data = response.data as { parlay?: any };
        if (data.parlay) {
          setActiveParlay(data.parlay);
          await refreshActiveParlay();
          setSelectedSide(null);
          triggerRefresh();
        } else {
          setError('Failed to add pick to parlay');
        }
      } else {
        setError(response.error?.message || 'Failed to add pick to parlay');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to add pick to parlay');
    } finally {
      setLoading(false);
    }
  };

  // Show signup prompt if not authenticated
  if (!user) {
    return (
      <div className="space-y-3">
        <div className="text-sm text-slate-400 mb-2">
          {bet.displayText}
        </div>
        <div className="flex gap-2">
          <BetSelectionCard
            side={sideLabels.side1.value}
            label={sideLabels.side1.label}
            isSelected={false}
            disabled={true}
            onClick={() => {}}
          />
          <BetSelectionCard
            side={sideLabels.side2.value}
            label={sideLabels.side2.label}
            isSelected={false}
            disabled={true}
            onClick={() => {}}
          />
        </div>
        <div className="px-4 py-3 bg-slate-700/50 border border-slate-600 rounded-lg text-center">
          <p className="text-slate-300 text-sm mb-2">
            Sign up to make picks and build your streak!
          </p>
          <Link
            to="/"
            className="inline-block px-4 py-2 bg-orange-600 hover:bg-orange-700 text-white rounded-lg text-sm font-medium transition"
          >
            Get Started
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Two Side Cards */}
      <div className="flex gap-2">
        <BetSelectionCard
          side={sideLabels.side1.value}
          label={sideLabels.side1.label}
          isSelected={shownSide === sideLabels.side1.value}
          disabled={disabled}
          onClick={() => handleCardClick(sideLabels.side1.value)}
        />
        <BetSelectionCard
          side={sideLabels.side2.value}
          label={sideLabels.side2.label}
          isSelected={shownSide === sideLabels.side2.value}
          disabled={disabled}
          onClick={() => handleCardClick(sideLabels.side2.value)}
        />
      </div>

      {/* Action Buttons - appear when a side is selected */}
      {(selectedSide || single) && !gameStarted && !(single && inBuilder) && (
        <div className="flex gap-2">
          {!single && <button
            onClick={handleSave}
            disabled={loading || gameStarted}
            className={`
              flex-1 px-4 py-2 rounded-lg font-medium transition
              ${loading || gameStarted
                ? 'bg-slate-700 text-slate-500 cursor-not-allowed'
                : 'bg-orange-600 hover:bg-orange-700 text-white'
              }
            `}
          >
            {loading ? 'Saving...' : 'Save Pick'}
          </button>}
          {inBuilder ? null : isParlayBuilderOpen && activeParlay ? (
            <button
              onClick={handleAddToParlay}
              disabled={loading || gameStarted || activeParlay.betCount >= 5}
              className={`
                flex-1 px-4 py-2 rounded-lg font-medium transition
                ${loading || gameStarted || activeParlay.betCount >= 5
                  ? 'bg-slate-700 text-slate-500 cursor-not-allowed'
                  : 'bg-blue-600 hover:bg-blue-700 text-white'
                }
              `}
            >
              {loading ? 'Adding...' : 'Add to Parlay'}
            </button>
          ) : (
            <button
              onClick={handleStartParlay}
              disabled={loading || gameStarted}
              className={`
                flex-1 px-4 py-2 rounded-lg font-medium transition
                ${loading || gameStarted
                  ? 'bg-slate-700 text-slate-500 cursor-not-allowed'
                  : 'bg-blue-600 hover:bg-blue-700 text-white'
                }
              `}
            >
              {loading ? 'Starting...' : 'Start Parlay'}
            </button>
          )}
        </div>
      )}

      {/* Success Message */}
      {!selectedSide && (inBuilder || mine.length > 0) && (
        <div role="status" className="px-4 py-2 bg-green-900/30 border border-green-800 rounded-lg text-green-400 text-sm text-center">
          {single
            ? gameStarted
              ? 'Your pick is locked in.'
              : 'Pick saved! You can add it to a parlay later.'
            : inBuilder
              ? 'In the parlay you are building.'
              : 'In your parlay.'}
        </div>
      )}

      {/* Error Message */}
      {error && (
        <div className="px-4 py-2 bg-red-900/30 border border-red-800 rounded-lg text-red-400 text-sm">
          {error}
        </div>
      )}

      {/* New Parlay Warning Modal */}
      <ConfirmModal
        isOpen={showNewParlayWarning}
        title="Start New Parlay?"
        message="You have a parlay builder open. Starting a new parlay will close the current one. Continue?"
        confirmText="Continue"
        cancelText="Cancel"
        variant="default"
        onConfirm={() => {
          setShowNewParlayWarning(false);
          performStartParlay();
        }}
        onCancel={() => setShowNewParlayWarning(false)}
      />
    </div>
  );
}

