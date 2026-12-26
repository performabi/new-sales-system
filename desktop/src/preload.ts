import { contextBridge, ipcRenderer } from 'electron';
import type { PosDesktop } from '../../src/devices/desktop';

const listen = (channel: string) => (cb: (v: any) => void) => {
  const f = (_e: unknown, v: unknown) => cb(v);
  ipcRenderer.on(channel, f);
  return () => { ipcRenderer.removeListener(channel, f); };
};
const api: PosDesktop = {
  status: () => ipcRenderer.invoke('status'),
  onStatus: listen('status'),
  syncNow: () => ipcRenderer.invoke('sync'),
  problems: () => ipcRenderer.invoke('problems'),
  pair: (server, code) => ipcRenderer.invoke('pair', server, code),
  update: () => ipcRenderer.invoke('update'),
  devices: {
    state: () => ipcRenderer.invoke('devices:state'),
    onState: listen('devices'),
    list: () => ipcRenderer.invoke('devices:list'),
    local: () => ipcRenderer.invoke('devices:local'),
    setLocal: (v) => ipcRenderer.invoke('devices:set', v),
    findScale: () => ipcRenderer.invoke('devices:find'),
    print: (b) => ipcRenderer.invoke('devices:print', b),
  },
};
contextBridge.exposeInMainWorld('posDesktop', api);
