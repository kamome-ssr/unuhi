import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  Added,
  Asr,
  Batch,
  Edit,
  Exported,
  Fill,
  Library,
  ModelId,
  Models,
  Output,
  Picked,
  Prefs,
  Progress,
  Sheets,
  Summary,
  Taken,
  Update,
  View,
} from './subtitles'
const rpc = <T>(name: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(name, ...args)
const api = {
  choose: () => rpc<Picked>('choose'),
  drop: (files: File[]) =>
    rpc<Picked>(
      'drop',
      files.map((f) => webUtils.getPathForFile(f)),
    ),
  openPicked: () => rpc<View>('openPicked'),
  addPicked: () => rpc<Added>('addPicked'),
  library: () => rpc<Library>('library'),
  remove: (keys: string[]) => rpc<void>('remove', keys),
  make: (keys: string[], asr: Asr, local: boolean) => rpc<Summary>('make', keys, asr, local),
  sheet: (how: 'copy' | 'file') => rpc<Sheets | null>('sheet', how),
  reply: (how: 'paste' | 'file') => rpc<Fill | null>('reply', how),
  sheetAll: (keys: string[]) => rpc<Sheets | null>('sheetAll', keys),
  replyAll: () => rpc<Taken | null>('replyAll'),
  exportAll: (keys: string[], formats: Output[]) => rpc<Exported | null>('exportAll', keys, formats),
  batch: (fn: (b: Batch | null) => void) => {
    ipcRenderer.on('batch', (_, value) => fn(value))
  },
  demo: () => rpc<View>('demo'),
  previous: (key: string) => rpc<View>('previous', key),
  view: () => rpc<View>('view'),
  save: (key: string, data: Edit): string => ipcRenderer.sendSync('save', key, data),
  importFile: (lang: 'ja' | 'en' | 'project') => rpc<Edit | null>('importFile', lang),
  backup: () => rpc<boolean>('backup'),
  start: (asr: Asr, local: boolean) => rpc<View>('start', asr, local),
  finishPartial: () => rpc<View>('finishPartial'),
  cancel: () => rpc<void>('cancel'),
  redoLine: (i: number) => rpc<string>('redoLine', i),
  proxy: () => rpc<View>('proxy'),
  showFolder: () => rpc<void>('showFolder'),
  license: () => rpc<void>('license'),
  prefs: () => rpc<Prefs>('prefs'),
  savePrefs: (data: Prefs) => rpc<Prefs>('savePrefs', data),
  models: () => rpc<Models>('models'),
  fetchModel: (id: ModelId) => rpc<Models>('fetchModel', id),
  removeModel: (id: ModelId) => rpc<Models>('removeModel', id),
  showModels: () => rpc<void>('showModels'),
  settings: (fn: (tab: string) => void) => {
    ipcRenderer.on('settings', (_, tab) => fn(tab))
  },
  update: () => rpc<Update>('update'),
  checkUpdate: () => rpc<void>('checkUpdate'),
  restart: () => rpc<void>('restart'),
  releases: () => rpc<void>('releases'),
  updated: (fn: (u: Update) => void) => {
    ipcRenderer.on('update', (_, value) => fn(value))
  },
  output: (formats: Output[]) => rpc<{ folder: string; outputs: string[] } | null>('output', formats),
  progress: (fn: (p: Progress) => void) => {
    ipcRenderer.on('progress', (_, value) => fn(value))
  },
}
export type Api = typeof api
contextBridge.exposeInMainWorld('studio', api)
