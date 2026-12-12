import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { PiClient } from './api.js';
import type { IconName } from '../icons.js';

export interface ToastOptions {
  icon?: IconName;
  undo?: () => void;
}

export interface Ctx {
  client: PiClient;
  login: string;
  toast: (message: string, options?: ToastOptions) => void;
  /** Called when the Pi stops answering in the middle of use. */
  lost: () => void;
}

export const AppCtx = createContext<Ctx | undefined>(undefined);

export function useApp(): Ctx {
  const c = useContext(AppCtx);
  if (!c) throw new Error('no app context');
  return c;
}
