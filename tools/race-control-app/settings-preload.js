'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('gdsp', { saveSite: site => ipcRenderer.invoke('gdsp:save-site', site) });
