import { useSyncExternalStore } from 'react';
import { deviceManager } from './DeviceManager';

export const useDevices = () => useSyncExternalStore(deviceManager.subscribe, deviceManager.getState);
