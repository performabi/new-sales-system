// The bridge the installed till exposes to this page (see desktop/src/preload.ts).
import type { DeviceState } from './interfaces';

export interface TillStatus {
  paired: boolean;
  revoked: boolean;
  online: boolean;
  syncing: boolean;
  pending: number;
  problems: number;
  last_sync: string | null;
  data_from: string | null;
  till_name: string | null;
  store_name: string | null;
  server: string;
  version: string;
  /** Newer version ready to install, if any */
  update?: string | null;
}

export interface LocalDevices {
  scalePort?: string; // '' or undefined = find it automatically
  printer?: { type: 'windows' | 'serial' | 'network'; target: string };
}

export interface PosDesktop {
  status(): Promise<TillStatus>;
  onStatus(cb: (s: TillStatus) => void): () => void;
  syncNow(): Promise<TillStatus>;
  problems(): Promise<Array<{ id: string; at: string; total: number; error: string }>>;
  pair(server: string, code: string): Promise<{ ok: boolean; error?: string }>;
  update?(): Promise<{ ok: boolean; error?: string }>;
  devices: {
    state(): Promise<DeviceState>;
    onState(cb: (s: DeviceState) => void): () => void;
    list(): Promise<{ ports: Array<{ path: string; label: string }>; printers: string[] }>;
    local(): Promise<LocalDevices>;
    setLocal(v: LocalDevices): Promise<void>;
    findScale(): Promise<{ port: string | null }>;
    print(bytes: Uint8Array): Promise<{ ok: boolean; error?: string }>;
  };
}

declare global { interface Window { posDesktop?: PosDesktop } }

export const desktop: PosDesktop | undefined = typeof window === 'undefined' ? undefined : window.posDesktop;
