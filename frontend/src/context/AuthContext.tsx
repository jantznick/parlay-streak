import { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { api } from '../services/api';
import type { User, AuthContextType } from '../interfaces';

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [confirmEmailProblem, setConfirmEmailProblem] = useState('');

  // Check if user is logged in on mount
  useEffect(() => {
    checkAuth();
  }, []);

  const checkAuth = async () => {
    try {
      const response = await api.getCurrentUser();
      if (response.success && response.data?.user) {
        setUser(response.data.user);
      }
    } catch (error) {
      // Not logged in
      setUser(null);
    } finally {
      setLoading(false);
    }
  };

  /** Read the player again: the streak or insurance may have changed */
  const refreshUser = async () => {
    try {
      const response = await api.getCurrentUser();
      if (response.success && response.data?.user) setUser(response.data.user);
    } catch {
      // Keep showing what we have
    }
  };

  const login = async (email: string, password: string) => {
    const response = await api.login(email, password);
    // The answer to a sign-in has only part of the player
    if (response.success) await checkAuth();
  };

  const register = async (username: string, email: string, password: string, age: number) => {
    const response = await api.register(username, email, password, age);
    setConfirmEmailProblem(response.data?.emailSent === false ? response.data.message : '');
    if (response.success) await checkAuth();
  };

  const logout = async () => {
    await api.logout();
    setUser(null);
    setConfirmEmailProblem('');
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout, checkAuth, refreshUser, confirmEmailProblem, setConfirmEmailProblem }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

