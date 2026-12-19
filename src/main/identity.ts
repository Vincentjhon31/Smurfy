/**
 * The name Windows knows the app by. It decides which icon and name the taskbar and notifications show.
 * It must match `appId` in electron-builder.yml, because the installer writes it into the Smurfy shortcut.
 *
 * A development run needs its own. Electron makes a Start Menu shortcut for notifications, named "Electron" and
 * with Electron's logo. Sharing one identity makes Windows show that logo for the installed Smurfy too.
 */
export const appIdentity = (isPackaged: boolean): string => (isPackaged ? 'app.smurfy.desktop' : 'app.smurfy.desktop.dev');
