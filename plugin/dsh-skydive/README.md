# Skydive for DSH Web

Open the MiniSkydive floating bar from the bottom right of the DSH sidebar, just above Settings. Choose **Skydive** again to bring a hidden bar back. A DSH chat is optional. The native app keeps running if you close the browser.

## Install or update

Use DSH Web and MiniSkydive on the same Mac. Start DSH Web once to create its `web` profile. The plugin targets DSH `>=0.3.0-rc.4 <0.4.0-0` and requires Node.js 22 or later. Use a Node.js version supported by your DSH installation.

From the root of your MiniSkydive checkout, run

```sh
./install_dsh.sh
```

Restart DSH Web using your usual command and refresh the page. The button appears automatically. Rerun the installer after updating or moving the checkout.

- **DSH from source** — The script checks port 3080 for a running source checkout. If detection fails or a different CLI is on your PATH, run `./install_dsh.sh --dsh-root /path/to/deepseek-harness`.
- **DSH installed as a CLI** — Use `--dsh-bin /path/to/dsh` to select a specific executable. Set `DSH_HOME` to the instance's data directory if it differs from `~/.dsh`.
- **MiniSkydive from source** — The installer reuses `app/build/MiniSkydive.app` and the checkout's Python environment. If either is missing, it runs the [macOS installer](../../install.sh). See [MiniSkydive setup](../../README.md) for build prerequisites and model configuration.
- **Existing standalone app** — Use `--app /Applications/MiniSkydive.app` to select a working bundle. Keep it at the selected location. Quit other copies before installing.

The Web plugin uses DSH's authenticated local HTTP service. It can check application status and ask macOS to open the verified bundle. MiniSkydive handles permissions, microphone input, screen capture, desktop actions, and model configuration independently. A successful launch request only means macOS accepted the request. Check the native bar for connection or permission issues.

## Remove

```sh
./uninstall_dsh.sh
```

Use the same DSH selection options and `DSH_HOME` as when installing. Restart DSH Web and refresh. The native application, model settings and other plugins remain in place.

## Verify

Run `node --test plugin/dsh-skydive/tests/*.test.js` from the checkout root. The tests use temporary profiles. The packaging test needs a signed local build.

For a manual check, open DSH Web without starting a chat, click **Skydive**, hide the bar with **Option + Space** (default shortcut), and click **Skydive** again. Check that the same bar returns. With voice enabled, ask MiniSkydive to type into an empty document in TextEdit. Switching chats or closing the browser should leave the task running.
