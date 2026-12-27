import { useState, useEffect } from 'react';
import { useParlay } from '../../context/ParlayContext';
import { useBets } from '../../context/BetsContext';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { calculateInsuranceCost } from '@shared/utils/parlay';
import { ConfirmModal } from '../common/ConfirmModal';
import { getBetSideLabels } from '../../utils/betSides';
import type { ParlaySelection } from '../../interfaces';

/** What was picked: "Boston Celtics -6.5" */
function getSideDisplayLabel({ bet, game, selectedSide }: ParlaySelection): string {
  const { side1, side2 } = getBetSideLabels(bet, game);
  return selectedSide === side1.value ? side1.label : side2.label;
}

export function ParlayBuilder() {
  const { activeParlay, setActiveParlay, isParlayBuilderOpen, setIsParlayBuilderOpen, refreshActiveParlay } = useParlay();
  const { triggerRefresh } = useBets();
  const { user } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmLock, setConfirmLock] = useState(false);
  /** On a phone the builder is a bar at the bottom that opens over the page */
  const [expanded, setExpanded] = useState(false);
  const parlayId = activeParlay?.id;

  // Every parlay starts as the bar, so the picks stay in reach
  useEffect(() => setExpanded(false), [parlayId]);

  // Close builder if parlay is deleted or becomes invalid
  useEffect(() => {
    if (activeParlay && activeParlay.betCount === 0) {
      setActiveParlay(null);
      setIsParlayBuilderOpen(false);
    }
  }, [activeParlay, setActiveParlay, setIsParlayBuilderOpen]);

  // Don't render content if no active parlay
  if (!activeParlay) {
    return null;
  }

  const handleRemoveSelection = async (selectionId: string) => {
    if (loading) return;

    setLoading(true);
    setError(null);

    try {
      const response = await api.removeSelectionFromParlay(activeParlay.id, selectionId);
      if (response.success) {
        if (response.data) {
          const data = response.data as { message?: string; parlay?: any };
          if (data.message?.includes('deleted')) {
            // Parlay was deleted (no bets left or became invalid)
            setActiveParlay(null);
            setIsParlayBuilderOpen(false);
            triggerRefresh(); // Refresh when parlay is deleted
          } else if (data.parlay) {
            setActiveParlay(data.parlay);
            await refreshActiveParlay();
            triggerRefresh();
          }
        }
      } else {
        setError(response.error?.message || 'Failed to remove pick');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to remove pick');
    } finally {
      setLoading(false);
    }
  };

  const handleToggleInsurance = async () => {
    if (loading || activeParlay.betCount < 4) return;

    setLoading(true);
    setError(null);

    try {
      const response = await api.updateParlay(activeParlay.id, {
        insured: !activeParlay.insured
      });
      if (response.success && response.data?.parlay) {
        setActiveParlay(response.data.parlay);
        await refreshActiveParlay();
      } else {
        setError(response.error?.message || 'Failed to update insurance');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to update insurance');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveParlay = async () => {
    if (activeParlay.betCount < 2) {
      setError('Parlay must have at least 2 picks');
      return;
    }

    setSaving(true);
    setError(null);

    try {
      // Just verify the parlay exists (it's already saved)
      const response = await api.getParlay(activeParlay.id);
      if (response.success) {
        // Show success message briefly, then close builder
        setTimeout(() => {
          setSaving(false);
          setIsParlayBuilderOpen(false);
          triggerRefresh();
        }, 1000);
      } else {
        setError('Failed to verify parlay');
        setSaving(false);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to save parlay');
      setSaving(false);
    }
  };

  const handleClose = async () => {
    // If parlay only has 1 bet, convert it back to a single bet (delete parlay)
    if (activeParlay && activeParlay.betCount === 1) {
      try {
        await api.deleteParlay(activeParlay.id);
        triggerRefresh();
      } catch (err) {
        console.error('Error converting parlay to single bet:', err);
      }
    }
    // Clear the active parlay when closing
    setActiveParlay(null);
    setIsParlayBuilderOpen(false);
    triggerRefresh();
  };

  const handleLock = async () => {
    setConfirmLock(false);
    setLoading(true);
    setError(null);
    try {
      await api.lockParlay(activeParlay.id);
      setActiveParlay(null);
      setIsParlayBuilderOpen(false);
      triggerRefresh();
    } catch (err: any) {
      setError(err.message || 'Failed to lock parlay');
    } finally {
      setLoading(false);
    }
  };

  const performDeleteParlay = async () => {
    if (!activeParlay) return;

    setLoading(true);
    setError(null);

    try {
      const response = await api.deleteParlay(activeParlay.id);
      if (response.success) {
        setActiveParlay(null);
        setIsParlayBuilderOpen(false);
        triggerRefresh();
      } else {
        setError(response.error?.message || 'Failed to delete parlay');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to delete parlay');
    } finally {
      setLoading(false);
      setConfirmDelete(false);
    }
  };

  const handleDeleteParlay = () => {
    // For 1-bet parlays, no confirmation needed (just cancel)
    if (activeParlay.betCount === 1) {
      performDeleteParlay();
    } else {
      // For multi-bet parlays, show confirmation
      setConfirmDelete(true);
    }
  };

  // What it costs now, or what was paid
  const insuranceCost = activeParlay.insured
    ? activeParlay.insuranceCost
    : calculateInsuranceCost(activeParlay.betCount, user?.currentStreak ?? 0);
  // Locked only stops a new insurance; this parlay's own can still be taken off
  const insuranceBlocked = !activeParlay.insured && !!user?.insuranceLocked;
  const canInsure = activeParlay.betCount >= 4 && !activeParlay.lockedAt;
  const isLocked = activeParlay.lockedAt !== null && activeParlay.lockedAt !== undefined;

  return (
    <>
    <div className={`fixed inset-x-0 bottom-0 max-h-[85vh] rounded-t-lg lg:left-auto lg:right-4 lg:top-4 lg:bottom-4 lg:w-80 lg:max-h-none lg:rounded-lg bg-slate-900 border border-slate-800 shadow-xl z-40 flex flex-col transition-all duration-300 ease-in-out ${
      isParlayBuilderOpen
        ? 'opacity-100 translate-x-0'
        : 'opacity-0 translate-y-full lg:translate-y-0 lg:translate-x-full pointer-events-none'
    }`}>
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-3">
        <button
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
          className="lg:hidden flex-1 min-w-0 -my-3 py-3 flex items-center gap-3 text-left"
        >
          <span className="text-lg font-bold text-white">Parlay Builder</span>
          <span className="text-sm text-slate-400 whitespace-nowrap">{activeParlay.betCount}/5</span>
          <span className="text-sm font-bold text-orange-400">{activeParlay.parlayValue > 0 && `+${activeParlay.parlayValue}`}</span>
          <span className="ml-auto text-sm text-slate-300 whitespace-nowrap">{expanded ? 'Hide ▼' : 'Show ▲'}</span>
        </button>
        <h3 className="hidden lg:block text-lg font-bold text-white">Parlay Builder</h3>
        <button
          onClick={handleClose}
          aria-label="Close"
          className="-my-3 -mr-4 px-4 py-3 text-slate-400 hover:text-white transition"
        >
          ✕
        </button>
      </div>

      {/* Content */}
      <div className={`${expanded ? '' : 'hidden'} lg:block flex-1 overflow-y-auto overscroll-contain p-4 space-y-4`}>
        {/* Warning for 1-bet parlay */}
        {activeParlay.betCount === 1 && (
          <div className="bg-yellow-900/30 border border-yellow-800 rounded-lg p-3">
            <p className="text-sm text-yellow-400 mb-2">
              ⚠️ Add at least one more pick to create a valid parlay.
            </p>
            <button
              onClick={handleDeleteParlay}
              disabled={loading}
              className="text-xs text-red-400 hover:text-red-300 underline disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Parlay Info */}
        <div className="bg-slate-800/50 rounded-lg p-3">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm text-slate-400">Picks</span>
            <span className="text-lg font-bold text-white">{activeParlay.betCount}/5</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm text-slate-400">Value</span>
            <span className="text-lg font-bold text-orange-400">
              {activeParlay.parlayValue > 0 ? `+${activeParlay.parlayValue}` : '0'}
            </span>
          </div>
          {isLocked && (
            <div className="mt-2 pt-2 border-t border-slate-700">
              <span className="text-xs text-yellow-400">🔒 Locked</span>
            </div>
          )}
        </div>

        {/* Bet Slots */}
        <div className="space-y-2">
          <div className="text-sm font-semibold text-slate-300 mb-2">Picks</div>
          {[1, 2, 3, 4, 5].map((slotNum) => {
            const selection = activeParlay.selections[slotNum - 1];
            return (
              <div
                key={slotNum}
                className={`
                  p-3 rounded-lg border
                  ${selection
                    ? 'bg-slate-800/50 border-slate-700'
                    : 'bg-slate-800/30 border-slate-800 border-dashed'
                  }
                `}
              >
                {selection ? (
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <div className="text-xs text-slate-400 mb-1">
                          {selection.game.homeTeam} vs {selection.game.awayTeam}
                        </div>
                        <div className="text-sm text-white font-medium">
                          {selection.bet.displayText}
                        </div>
                        <div className="text-xs text-orange-400 mt-1">
                          {getSideDisplayLabel(selection)}
                        </div>
                      </div>
                      {!isLocked && (
                        <button
                          onClick={() => handleRemoveSelection(selection.id)}
                          disabled={loading}
                          aria-label="Remove"
                          className="-m-3 p-3 text-red-400 hover:text-red-300 text-lg lg:text-sm font-bold"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-2">
                    <span className="text-xs text-slate-500">Slot {slotNum}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Insurance Toggle */}
        {canInsure && (
          <div className="bg-slate-800/50 rounded-lg p-3 space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-sm text-slate-300">Insurance</label>
              <button
                onClick={handleToggleInsurance}
                role="switch"
                aria-checked={activeParlay.insured}
                aria-label="Insurance"
                disabled={loading || insuranceBlocked}
                className={`
                  relative w-12 h-6 rounded-full transition
                  ${activeParlay.insured
                    ? 'bg-orange-600'
                    : 'bg-slate-700'
                  }
                  ${loading || insuranceBlocked
                    ? 'opacity-50 cursor-not-allowed'
                    : 'cursor-pointer'
                  }
                `}
              >
                <div
                  className={`
                    absolute top-1 left-1 w-4 h-4 bg-white rounded-full transition
                    ${activeParlay.insured ? 'translate-x-6' : 'translate-x-0'}
                  `}
                />
              </button>
            </div>
            {!insuranceBlocked && (
              <div className="text-xs text-slate-400 space-y-1">
                <div>Cost: {insuranceCost} streak</div>
                <div className={activeParlay.insured ? 'text-green-400' : ''}>
                  Net if win: {activeParlay.parlayValue < insuranceCost ? '' : '+'}{activeParlay.parlayValue - insuranceCost}
                </div>
              </div>
            )}
            {insuranceBlocked && (
              <div className="text-xs text-yellow-400">
                Insurance locked - complete an uninsured pick first
              </div>
            )}
          </div>
        )}

        {/* Error Message */}
        {error && (
          <div className="px-3 py-2 bg-red-900/30 border border-red-800 rounded-lg text-red-400 text-sm">
            {error}
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className={`${expanded ? '' : 'hidden'} lg:block px-4 py-3 border-t border-slate-800 space-y-2`}>
        {!isLocked && (
          <>
            <button
              onClick={handleSaveParlay}
              disabled={saving || activeParlay.betCount < 2}
              className={`
                w-full px-4 py-2 rounded-lg font-medium transition
                ${saving || activeParlay.betCount < 2
                  ? 'bg-slate-700 text-slate-500 cursor-not-allowed'
                  : 'bg-orange-600 hover:bg-orange-700 text-white'
                }
              `}
            >
              {saving ? 'Saved!' : 'Save Parlay'}
            </button>
            {activeParlay.betCount >= 2 && (
              <button
                onClick={() => setConfirmLock(true)}
                disabled={loading}
                className="w-full px-4 py-2 rounded-lg font-medium bg-slate-800 hover:bg-slate-700 text-yellow-400 transition"
              >
                🔒 Lock Parlay
              </button>
            )}
            <button
              onClick={() => setConfirmDelete(true)}
              disabled={loading}
              className="w-full px-4 py-2 rounded-lg font-medium bg-red-900/50 hover:bg-red-900/70 text-red-400 transition"
            >
              Delete Parlay
            </button>
          </>
        )}
      </div>
    </div>

      <ConfirmModal
        isOpen={confirmLock}
        title="Lock Parlay"
        message="Once locked, you cannot change or delete this parlay. It locks by itself when its first game starts."
        confirmText="Lock"
        cancelText="Cancel"
        onConfirm={handleLock}
        onCancel={() => setConfirmLock(false)}
      />

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        isOpen={confirmDelete}
        title="Delete Parlay"
        message="Are you sure you want to delete this parlay? This action cannot be undone."
        confirmText="Delete"
        cancelText="Cancel"
        variant="danger"
        onConfirm={performDeleteParlay}
        onCancel={() => setConfirmDelete(false)}
      />
    </>
  );
}

