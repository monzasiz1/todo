import { useEffect, useState } from 'react';
import { api } from '../utils/api';
import { useAuthStore } from '../store/authStore';

export function useBillingPlan() {
  const userId = useAuthStore((state) => state.user?.id);
  const [state, setState] = useState({
    userId: null,
    loading: false,
    data: null,
    error: null,
  });

  useEffect(() => {
    let active = true;
    if (!userId) {
      setState({ userId: null, loading: false, data: null, error: null });
      return () => { active = false; };
    }

    setState({ userId, loading: true, data: null, error: null });
    api.getMyPlan()
      .then((data) => {
        if (!data || !['free', 'pro', 'team'].includes(data.plan)) {
          throw new Error('Der Abo-Status konnte nicht gelesen werden.');
        }
        if (active) setState({ userId, loading: false, data, error: null });
      })
      .catch((error) => {
        if (active) setState({ userId, loading: false, data: null, error });
      });

    return () => { active = false; };
  }, [userId]);

  const matchesCurrentUser = state.userId === userId;
  return {
    plan: matchesCurrentUser ? state.data?.plan ?? null : null,
    subscriptionSource: matchesCurrentUser ? state.data?.subscription_source ?? null : null,
    loading: Boolean(userId) && (!matchesCurrentUser || state.loading),
    error: matchesCurrentUser ? state.error : null,
  };
}
