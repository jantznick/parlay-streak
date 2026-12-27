import { createContext, useContext, useState, ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { getTodayDateString } from '../utils/formatting';
import type { BetsContextType, MyPick } from '../interfaces';

const BetsContext = createContext<BetsContextType | undefined>(undefined);

export function BetsProvider({ children }: { children: ReactNode }) {
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [myPicks, setMyPicks] = useState<MyPick[]>([]);
  // The day is in the address (?day=2027-01-05), so reload and Back keep it. No day is today.
  const [params, setParams] = useSearchParams();
  const day = params.get('day');
  const selectedDate = day && /^\d{4}-\d{2}-\d{2}$/.test(day) && !isNaN(Date.parse(day)) ? day : null;

  const setSelectedDate = (date: string | null) => {
    setParams(date && date !== getTodayDateString() ? { day: date } : {});
  };

  const triggerRefresh = () => {
    setRefreshTrigger(prev => prev + 1);
  };

  return (
    <BetsContext.Provider
      value={{
        refreshTrigger,
        triggerRefresh,
        selectedDate,
        setSelectedDate,
        myPicks,
        setMyPicks,
      }}
    >
      {children}
    </BetsContext.Provider>
  );
}

export function useBets() {
  const context = useContext(BetsContext);
  if (context === undefined) {
    throw new Error('useBets must be used within a BetsProvider');
  }
  return context;
}

