import { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { Alert } from 'react-native';
import { api } from '../services/api';
import type { User, AuthContextType } from '../interfaces';

/** The email to confirm the address did not go out: says why, and can send it again */
function confirmEmailNotSent(why: string) {
  const sendAgain = async () => {
    try {
      await api.resendVerificationEmail();
      Alert.alert('Email sent', 'Please check your inbox.');
    } catch (error: any) {
      confirmEmailNotSent(error.message || 'We could not send the email. Please try again in a few minutes.');
    }
  };
  Alert.alert('The email to confirm your address did not go out', why, [
    { text: 'Later', style: 'cancel' },
    { text: 'Send it again', onPress: sendAgain },
  ]);
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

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
      setUser(null);
    } finally {
      setLoading(false);
    }
  };

  const login = async (email: string, password: string) => {
    const response = await api.login(email, password);
    if (response.success && response.data?.user) {
      setUser(response.data.user);
    }
  };

  const register = async (username: string, email: string, password: string, age: number) => {
    const response = await api.register(username, email, password, age);
    if (response.success && response.data?.user) {
      setUser(response.data.user);
      if (response.data.emailSent === false) confirmEmailNotSent(response.data.message);
    }
  };

  const logout = async () => {
    await api.logout();
    setUser(null);
  };

  const deleteAccount = async () => {
    await api.deleteAccount();
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout, deleteAccount, checkAuth }}>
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

