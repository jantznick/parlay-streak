import { useState } from 'react';
import { api } from '../../services/api';
import { getHandResults } from '../../utils/betSides';
import { Modal } from '../common/Modal';
import type { Bet, Game } from '../../interfaces';

interface SettleByHandModalProps {
  bet: Bet;
  game: Pick<Game, 'homeTeam' | 'awayTeam' | 'metadata'>;
  onClose: () => void;
  onSettled: () => void;
}

/** Enter or void the result of an unsettled bet, or correct a settled one */
export function SettleByHandModal({ bet, game, onClose, onSettled }: SettleByHandModalProps) {
  const [result, setResult] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const correcting = bet.outcome !== 'pending';
  const options = getHandResults(bet, game);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const response = await (correcting ? api.correctBet : api.settleBetByHand).call(api, bet.id, result, reason.trim());
      if (response.success) {
        onSettled();
        return;
      }
      setError(response.error?.message || 'The result could not be saved');
    } catch (e: any) {
      setError(e.message || 'The result could not be saved');
    }
    setSaving(false);
  };

  return (
    <Modal isOpen onClose={onClose} title={correcting ? 'Correct result' : 'Enter result'} subtitle={`${game.awayTeam} @ ${game.homeTeam}`} size="sm">
      <div className="p-6 space-y-4">
        <p className="text-white font-medium">{bet.displayTextOverride || bet.displayText}</p>
        <fieldset className="space-y-2">
          <legend className="text-sm text-slate-400 mb-2">Result</legend>
          {options.map((option) => (
            <label key={option.value} className="flex items-center gap-2 text-sm text-white cursor-pointer">
              <input
                type="radio"
                name="result"
                value={option.value}
                checked={result === option.value}
                onChange={() => setResult(option.value)}
              />
              {option.label}
            </label>
          ))}
        </fieldset>
        <label className="block text-sm text-slate-400">
          Reason
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            rows={2}
            placeholder="For example: checked the official box score"
            className="mt-1 w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded text-white"
          />
        </label>
        <p className="text-xs text-slate-400">
          {correcting
            ? "The points, parlays and streaks of everyone who picked this bet are worked out again right away."
            : "Players' streaks and parlays are updated right away."}
        </p>
        {error && <p className="text-sm text-red-400">{error}</p>}
        <div className="flex gap-3 justify-end">
          <button onClick={onClose} className="px-4 py-2 bg-slate-700 hover:bg-slate-600 text-white rounded-lg transition">
            Cancel
          </button>
          <button
            onClick={save}
            disabled={!result || !reason.trim() || saving}
            className="px-4 py-2 bg-orange-600 hover:bg-orange-700 disabled:bg-slate-700 disabled:text-slate-500 text-white rounded-lg transition"
          >
            {saving ? 'Saving...' : 'Save result'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
