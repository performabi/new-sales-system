export type DeviceKind = 'scale' | 'printer' | 'drawer' | 'scanner';

/** How a scale talks. Lives in the device catalogue, so new models need no code. */
export interface ScaleProfile {
  protocol: 'digi' | 'ascii' | 'bare' | 'custom';
  /** custom only: first capture group is the weight */
  regex?: string;
  /** custom and bare only */
  unit?: 'kg' | 'g' | 'lb';
  baud?: number;
  dataBits?: 7 | 8;
  stopBits?: 1 | 2;
  parity?: 'none' | 'even' | 'odd';
  /** none = scale streams; auto = ask only if it stays quiet; or hex bytes to send, e.g. "57 0D" */
  poll?: string;
}

export interface PrinterProfile { language?: 'escpos'; columns?: number; baud?: number }
export interface DrawerProfile { pin?: 0 | 1 }

export interface DeviceSlot<T> { enabled: boolean; profile_id: string; name: string; config: T }

export interface DeviceConfig {
  scale: DeviceSlot<ScaleProfile>;
  printer: DeviceSlot<PrinterProfile>;
  drawer: DeviceSlot<DrawerProfile>;
  scanner: DeviceSlot<Record<string, never>>;
}

export interface DeviceProfile { profile_id: string; kind: DeviceKind; name: string; config: Record<string, unknown>; is_active: boolean }

export type LinkState = 'off' | 'connecting' | 'connected' | 'error';
export interface Weight { kg: number; stable: boolean }

export interface DeviceState {
  scale: { link: LinkState; message?: string; weight: Weight | null };
  printer: { link: LinkState; message?: string };
}

export interface ReceiptLine {
  type: 'title' | 'text' | 'center' | 'bold' | 'rule' | 'image' | 'barcode';
  image?: { w: number; h: number; bits: string; data: string };
  text?: string;
  value?: string;
}
