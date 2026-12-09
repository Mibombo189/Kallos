// Stand-in for the 'electron' module so main-process modules can be unit tested in
// plain Node (see scripts/run-tests.mjs). Only what imported modules touch at load time.
import { tmpdir } from 'os'
import { join } from 'path'

export const app = {
  getPath: (): string => join(tmpdir(), 'kallos-tests'),
  isPackaged: false
}

export const safeStorage = {
  isEncryptionAvailable: (): boolean => false,
  encryptString: (s: string): Buffer => Buffer.from(s),
  decryptString: (b: Buffer): string => b.toString()
}

// Used by webTools.ts (the tests only call its pure URL checks).
export const session = {}
export class BrowserWindow {}
// Used by localAi.ts (the tests only call pickLocalCtx).
export const net = {}
