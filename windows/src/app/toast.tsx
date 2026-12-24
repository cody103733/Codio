// Short messages in the top right corner ("Trying source 2 of 5", "Skipped the intro").

import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import styles from './App.less';

export type ToastMessage = {
    type?: 'info' | 'success' | 'error',
    title?: string,
    message?: string,
    timeout?: number,
};

type Shown = ToastMessage & { id: number };

const ToastContext = createContext<{ show: (toast: ToastMessage) => void }>({ show: () => { /* no provider */ } });

export const ToastProvider = ({ children }: { children: React.ReactNode }) => {
    const [shown, setShown] = useState<Shown[]>([]);
    const next = useRef(1);
    const hide = useCallback((id: number) => setShown((list) => list.filter((t) => t.id !== id)), []);
    const show = useCallback((toast: ToastMessage) => {
        const id = next.current++;
        setShown((list) => [...list.slice(-3), { ...toast, id }]);
        setTimeout(() => hide(id), toast.timeout ?? 4000);
    }, [hide]);
    const value = useMemo(() => ({ show }), [show]);
    return (
        <ToastContext.Provider value={value}>
            {children}
            <div className={styles['toasts']}>
                {shown.map((t) => (
                    <div key={t.id} className={`${styles['toast']} ${styles[t.type ?? 'info'] ?? ''}`} onClick={() => hide(t.id)}>
                        {t.title ? <div className={styles['toast-title']}>{t.title}</div> : null}
                        {t.message ? <div className={styles['toast-message']}>{t.message}</div> : null}
                    </div>
                ))}
            </div>
        </ToastContext.Provider>
    );
};

export const useToast = () => useContext(ToastContext);
