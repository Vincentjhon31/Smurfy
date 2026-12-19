// A stand-in for electron-updater in end-to-end tests (SMURFY_UPDATER). Version 9.9.9 is always available, it downloads
// in a few steps, and installing writes SMURFY_UPDATER_MARK and quits, as the real one quits to run the installer.
import { writeFileSync } from 'node:fs';
import { app } from 'electron';

const listeners = new Map();
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

export const autoUpdater = {
  on(event, listener) {
    listeners.set(event, listener);
    return this;
  },
  async checkForUpdates() {
    await wait(100);
    return { isUpdateAvailable: true, updateInfo: { version: '9.9.9', releaseNotes: '- **New:** a feature from the stand-in\n- **Fixed:** something small' } };
  },
  async downloadUpdate() {
    for (const percent of [12.5, 48, 77.3, 100]) {
      await wait(250);
      listeners.get('download-progress')?.({ percent });
    }
    return [];
  },
  quitAndInstall(silent, runAfter) {
    if (process.env.SMURFY_UPDATER_MARK) writeFileSync(process.env.SMURFY_UPDATER_MARK, `installed ${silent} ${runAfter}`);
    app.exit(0);
  },
};
