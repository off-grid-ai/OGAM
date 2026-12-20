import { create } from 'zustand';

/** What the Gateway screen shows. The service owns every change; screens only read. */
export interface PhoneGatewayState {
  /** The person's switch, as saved. */
  enabled: boolean;
  status: 'off' | 'starting' | 'on' | 'failed';
  /** Why it failed, in words a person can act on. */
  error: string | null;
  /** Where other devices reach it, e.g. 192.168.1.20:17878. Null when the phone is not on Wi-Fi. */
  address: string | null;
  port: number;
  /** Requests answered since it was turned on. */
  served: number;
  lastUsedAt: number | null;
  /** Android keeps it running with the screen off; iOS only while the app is open. */
  background: 'unknown' | 'background' | 'foreground_only';
  set: (patch: Partial<Omit<PhoneGatewayState, 'set'>>) => void;
}

export const usePhoneGatewayStore = create<PhoneGatewayState>(set => ({
  enabled: false,
  status: 'off',
  error: null,
  address: null,
  port: 0,
  served: 0,
  lastUsedAt: null,
  background: 'unknown',
  set: patch => set(patch),
}));
