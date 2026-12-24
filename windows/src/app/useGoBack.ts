// Back: the page before, or (when Codio opened straight on a title or the player) that title's page or Home.

import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { backFallback } from './Pages';

const useGoBack = () => {
    const location = useLocation();
    const navigate = useNavigate();
    return useCallback(() => {
        if (window.history.state?.idx > 0) navigate(-1);
        else navigate(backFallback(location), { replace: true });
    }, [location, navigate]);
};

export default useGoBack;
