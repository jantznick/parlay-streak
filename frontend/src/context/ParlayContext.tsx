import { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { useAuth } from './AuthContext';
import { api } from '../services/api';
import type { Parlay, ParlayContextType } from '../interfaces';

const ParlayContext = createContext<ParlayContextType | undefined>(undefined);

export function ParlayProvider({ children }: { children: ReactNode }) {
  const { user, refreshUser } = useAuth();
  const [activeParlay, setActiveParlay] = useState<Parlay | null>(null);
  const [isParlayBuilderOpen, setIsParlayBuilderOpen] = useState(false);

  // The next player on this browser does not get this one's parlay
  useEffect(() => {
    setActiveParlay(null);
    setIsParlayBuilderOpen(false);
  }, [user?.id]);

  const refreshActiveParlay = async () => {
    if (!activeParlay) return;
    refreshUser(); // Changing a parlay can give an insurance cost back
    
    try {
      const response = await api.getParlay(activeParlay.id);
      if (response.success && response.data?.parlay) {
        setActiveParlay(response.data.parlay);
      }
    } catch (error) {
      console.error('Error refreshing parlay:', error);
    }
  };

  return (
    <ParlayContext.Provider
      value={{
        activeParlay,
        setActiveParlay,
        refreshActiveParlay,
        isParlayBuilderOpen,
        setIsParlayBuilderOpen,
      }}
    >
      {children}
    </ParlayContext.Provider>
  );
}

export function useParlay() {
  const context = useContext(ParlayContext);
  if (context === undefined) {
    throw new Error('useParlay must be used within a ParlayProvider');
  }
  return context;
}

