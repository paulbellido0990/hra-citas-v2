import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router';
import { ApiClientError, httpClient } from '../shared/api/httpClient';

interface Identity {
  authLevel: 'STANDARD' | 'MFA_PENDING' | 'MFA_VERIFIED';
  mfaStatus: 'NOT_REQUIRED' | 'REQUIRED_UNCONFIGURED' | 'ENROLLMENT_PENDING' | 'ENABLED';
  account: { id: string; email: string; roles: string[]; hasLinkedHospitalRecord: boolean };
}

type AuthState =
  | { status: 'checking' | 'anonymous' | 'mfa-pending' | 'unavailable' }
  | { status: 'authenticated'; identity: Identity };

interface AuthContextValue {
  state: AuthState;
  notice: string;
  login: (email: string, password: string) => Promise<void>;
  completeMfa: (enrolling: boolean, code: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth() {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('AuthProvider es obligatorio.');
  return auth;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [state, setState] = useState<AuthState>({ status: 'checking' });
  const [notice, setNotice] = useState('');
  const hadSession = useRef(false);
  const transition = useRef(false);
  const refreshVersion = useRef(0);

  const invalidateRefresh = useCallback(() => {
    refreshVersion.current++;
  }, []);

  const refresh = useCallback(async () => {
    if (transition.current) return;
    const version = ++refreshVersion.current;
    try {
      const response = await httpClient.get<Identity>('/auth/me');
      if (version !== refreshVersion.current) return;
      hadSession.current = true;
      setState({ status: 'authenticated', identity: response.data });
    } catch (error) {
      if (version !== refreshVersion.current) return;
      if (error instanceof ApiClientError && error.status === 401) {
        if (error.code === 'MFA_REQUIRED') {
          hadSession.current = true;
          setState({ status: 'mfa-pending' });
          return;
        }
        if (hadSession.current) {
          httpClient.invalidateCsrfToken();
          setNotice('Tu sesión terminó. Vuelve a iniciar sesión.');
        }
        hadSession.current = false;
        setState({ status: 'anonymous' });
        return;
      }
      setState({ status: 'unavailable' });
    }
  }, []);

  useEffect(() => {
    function onFocus() {
      void refresh();
    }

    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      invalidateRefresh();
    };
  }, [invalidateRefresh, refresh]);

  useEffect(() => {
    void refresh();
  }, [pathname, refresh]);

  async function renewCsrf() {
    try {
      await httpClient.renewCsrfTokenAfterSessionRotation();
    } catch {
      setNotice(
        'No pudimos renovar la protección de la sesión. Se volverá a solicitar al continuar.',
      );
    }
  }

  async function login(email: string, password: string) {
    transition.current = true;
    invalidateRefresh();
    setNotice('');
    try {
      const { data } = await httpClient.post<Identity>('/auth/login', { email, password });
      hadSession.current = true;
      setState(
        data.authLevel === 'MFA_PENDING'
          ? { status: 'mfa-pending' }
          : { status: 'authenticated', identity: data },
      );
      await renewCsrf();
    } finally {
      transition.current = false;
    }
  }

  async function completeMfa(enrolling: boolean, code: string) {
    transition.current = true;
    invalidateRefresh();
    try {
      const path = enrolling ? '/auth/mfa/enroll/confirm' : '/auth/mfa/verify';
      const { data } = await httpClient.post<Identity>(path, { code });
      hadSession.current = true;
      setState({ status: 'authenticated', identity: data });
      setNotice('Segundo factor verificado.');
      await renewCsrf();
    } catch (error) {
      if (
        error instanceof ApiClientError &&
        (error.status === 429 || error.code === 'UNAUTHENTICATED')
      ) {
        httpClient.invalidateCsrfToken();
        hadSession.current = false;
        setState({ status: 'anonymous' });
        setNotice(
          error.status === 429
            ? 'Demasiados intentos. Espera antes de volver a iniciar sesión.'
            : 'Tu sesión terminó. Vuelve a iniciar sesión.',
        );
      }
      throw error;
    } finally {
      transition.current = false;
    }
  }

  async function logout() {
    transition.current = true;
    invalidateRefresh();
    setNotice('');
    try {
      await httpClient.renewCsrfTokenAfterSessionRotation();
      try {
        await httpClient.post<void>('/auth/logout');
        setNotice('Cerraste sesión.');
      } catch (error) {
        if (!(error instanceof ApiClientError) || error.status !== 401) throw error;
        setNotice('Tu sesión terminó. Vuelve a iniciar sesión.');
      }
      hadSession.current = false;
      setState({ status: 'anonymous' });
      await renewCsrf();
    } finally {
      transition.current = false;
    }
  }

  return (
    <AuthContext.Provider value={{ state, notice, login, logout, refresh, completeMfa }}>
      {children}
    </AuthContext.Provider>
  );
}
