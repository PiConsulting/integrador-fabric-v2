import { createContext, useContext, type ReactNode } from 'react';

export type TonoToast = 'verde' | 'rojo' | 'amarillo';
export type MostrarToast = (tono: TonoToast, texto: ReactNode) => void;

export const ToastContext = createContext<MostrarToast>(() => {});

/** Muestra un aviso flotante abajo a la derecha (se cierra solo). */
export const useToast = () => useContext(ToastContext);
