/**
 * Context-related interfaces for the frontend
 */

import { User } from './user';
import { Parlay } from './parlay';

export interface AuthContextType {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (username: string, email: string, password: string, age: number) => Promise<void>;
  logout: () => Promise<void>;
  checkAuth: () => Promise<void>;
  refreshUser: () => Promise<void>;
  /** Why the email to confirm the address did not go out, or empty */
  confirmEmailProblem: string;
  setConfirmEmailProblem: (problem: string) => void;
}

export interface ParlayContextType {
  activeParlay: Parlay | null;
  setActiveParlay: (parlay: Parlay | null) => void;
  refreshActiveParlay: () => Promise<void>;
  isParlayBuilderOpen: boolean;
  setIsParlayBuilderOpen: (open: boolean) => void;
}

/** One of the player's own picks on the day shown */
export interface MyPick {
  selectionId: string;
  betId: string;
  side: string;
  /** null for a single pick */
  parlayId: string | null;
}

export interface BetsContextType {
  myPicks: MyPick[];
  setMyPicks: (picks: MyPick[]) => void;
  refreshTrigger: number;
  triggerRefresh: () => void;
  selectedDate: string | null;
  setSelectedDate: (date: string | null) => void;
}

