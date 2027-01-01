import { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';

/** Says that the email to confirm the address did not go out, after signing up or changing the address, and sends it again */
export function ConfirmEmailNotice() {
  const { user, confirmEmailProblem, setConfirmEmailProblem } = useAuth();
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  const sendAgain = async () => {
    setSending(true);
    try {
      await api.resendVerificationEmail();
      setSent(true);
      setConfirmEmailProblem('');
    } catch (err: any) {
      setConfirmEmailProblem(err.message || 'We could not send the email. Please try again in a few minutes.');
    } finally {
      setSending(false);
    }
  };

  if (!user || user.emailVerified) return null;
  if (confirmEmailProblem) {
    return (
      <div role="alert" className="mb-8 rounded-lg border border-red-800 bg-red-900/20 p-4">
        <p className="text-sm sm:text-base text-red-400 mb-3">
          The email to confirm your address did not go out. {confirmEmailProblem}
        </p>
        <button
          type="button"
          onClick={sendAgain}
          disabled={sending}
          className="px-4 py-2 bg-orange-600 hover:bg-orange-700 text-white font-semibold rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {sending ? 'Sending...' : 'Send it again'}
        </button>
      </div>
    );
  }
  if (!sent) return null;
  return (
    <p role="status" className="mb-8 rounded-lg border border-green-800 bg-green-900/20 p-4 text-green-400">
      Verification email sent! Please check your inbox.
    </p>
  );
}
