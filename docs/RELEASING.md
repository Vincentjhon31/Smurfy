# Releasing Smurfy

How to make an installer, sign it, and get new versions to people who already have Smurfy.

## Make a release

1. Raise `version` in `package.json`. Use `0.9.1` for fixes and `0.10.0` for new features.
2. Write `release-notes/<version>.md`. Users read it in the update window before they download.
3. Build it here. This tests everything and gives you the new `release\Smurfy-Setup.exe` and `release\win-unpacked` to try:

```powershell
npm run release
```

The script runs every test, builds, packs, signs if a certificate is set up, and checks the result: the signature, the security locks in the
program file, the checksum in the release information, and the update address inside the app. It stops at the first problem. `--skip-tests` leaves out the tests if you have just run them.

It builds in `release\.staging` first, so a failed build leaves the last good one alone. Then `release\` holds **one version only, the newest**:

| File | What it is |
| --- | --- |
| `release\Smurfy-Setup.exe` | The installer. Each build replaces it; there are no copies named by version. |
| `release\Smurfy-Setup.exe.blockmap`, `release\latest.yml` | For updates. They go to GitHub with the installer. |
| `release\win-unpacked\Smurfy.exe` | The same version, unpacked: open it to try a change without installing. |
| `release\SHA256.txt` | Lets people check a copy they got some other way. |

If Smurfy is open from `release\win-unpacked`, that folder can't be replaced while it runs. The installer is still put in place, and the script says so.
Close that Smurfy, then:

```powershell
npm run release:place
```

## Updates

Installed copies look for new versions in the releases of the GitHub repository named under `publish` in `electron-builder.yml`
(now `Vincentjhon31/Smurfy`). It is fixed inside each installer, so choose it before you give the installer to anyone.
**The repository must be public**: Smurfy sends no password, and a password inside the app would be readable by everyone who has it.
To keep the code private, make a second, public repository only for releases (for example `Smurfy-releases`) and name that one.

### Publish it: GitHub Actions does the rest

When the build is right, commit and send it:

```powershell
git add -A
```

```powershell
git commit -m "Release 0.15.0"
```

```powershell
npm run ship
```

`npm run ship` checks that everything is committed, that you are on `main` and that the notes are there, then tags the commit `v<version>` and pushes
`main` and the tag. The tag starts [.github/workflows/release.yml](../.github/workflows/release.yml) on GitHub, which in about ten minutes:

1. stops if the tag doesn't match `version` in `package.json`, or the notes are missing,
2. installs, type-checks and runs the unit tests,
3. builds and checks the installer the same way `npm run release` does,
4. makes the release `v<version>` with the notes, `Smurfy-Setup.exe`, its `.blockmap` and `latest.yml`. GitHub shows it only once all three are there.

Watch it under **Actions** on GitHub. If it fails, nothing is published: fix it, delete the tag (`git push origin :refs/tags/v0.15.0` and `git tag -d v0.15.0`),
commit, and `npm run ship` again. The built files of a failed run are kept for a week under the run, as an artifact.

Without GitHub Actions, `npm run publish:github` publishes what is in `release\` from this computer (needs `gh auth login`; `-- --draft` for a draft).

What Smurfy does with it:
- It looks 20 seconds after it starts and every 6 hours, unless that is switched off in Settings. GitHub sees an IP address and the version, nothing else.
- A window shows the new version and what is new: **Download now** or **Later**. Download now shows the progress, then Smurfy closes, installs it and opens again.
  If agents are still working, it asks first. Later waits for the next start; the status bar keeps a link to the window, and Settings has the same buttons.
- A download whose checksum doesn't match `latest.yml` is thrown away. If Smurfy is signed, so is one that isn't signed by the same publisher.

**Without a signature, whoever controls the GitHub account controls what gets installed.** Protect it with a strong password and two-step sign-in.

To take back a bad release, release the older code under a higher version number. Smurfy never goes back to a lower one, and an older version refuses data a newer one has changed.
Copies made before 0.14.0 have no update address: install 0.14.0 on them once by hand.

## Signing

An unsigned installer works, but Windows SmartScreen shows “Windows protected your PC” to everyone who runs it (**More info → Run anyway**). Signing needs a certificate that
only you can buy, because the seller checks who you are.

| Option | Notes (December 2026) |
| --- | --- |
| OV code signing certificate | Sold worldwide to people and organizations. Roughly 130 to 300 US dollars a year. The key is on a USB token or in the seller's cloud service. |
| Azure Artifact Signing (was Trusted Signing) | Microsoft's cheaper service. For individuals only in the USA and Canada, so not an option from the Philippines at the moment. |

Check the current rules before you buy: [Microsoft's overview](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options).
A signature does not remove the warning at once. Windows also waits until enough people have installed the program without trouble.

With a certificate in a file, set these before `npm run release`, in the same terminal. Never put them in a file in this folder.

```powershell
$env:CSC_LINK = "D:\secure\smurfy.pfx"
```

```powershell
$env:CSC_KEY_PASSWORD = Read-Host "Certificate password"
```

For a USB token, add `signtoolOptions: { certificateSubjectName: "Your name as in the certificate" }` under `win:` in `electron-builder.yml`.
Signing has not been tested yet, as there is no certificate.

## Before giving it to others

- The name “Smurfy” is close to a registered trademark. See [REFERENCE_ANALYSIS.md](REFERENCE_ANALYSIS.md).
- Try the installer on a clean Windows 10 and a clean Windows 11. So far it was tested on one Windows 11 computer.
- Everybody needs their own Claude Code and their own plan. Smurfy contains neither.
- The licenses of the software inside Smurfy are collected by `npm run notices` and installed with it. The script stops if a new package has a license that needs a look.
