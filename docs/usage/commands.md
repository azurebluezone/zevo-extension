# Commands

Open the VS Code Command Palette with `Ctrl+Shift+P` / `Cmd+Shift+P`.

| Command | Purpose |
|---|---|
| **Configure Server** | Set the required server URL and API key. URL is saved in User or Workspace Settings; key goes to SecretStorage. |
| **Test Server Connection** | Request the model list from the configured endpoint. |
| **Refresh Models** | Refresh the model list from the configured endpoint. |
| **Edit Custom Headers** | Add or remove custom HTTP headers in SecretStorage. |
| **Show Output Log** | Open extension diagnostics. |
| **Reset Extension State + Reconnect** | Clear extension caches and retry the configured endpoint. Does not manage server processes. |
| **Set Agent Phase** | Choose **Auto** (default), **Vampire — Plan** (read-only), or **Zombie — Build** (full tool catalog, 30 minutes). In Auto, a request that asks for a change enters build; a read-only question stays in plan. The model cannot switch the phase itself. |

Command IDs are listed in `package.json` under `contributes.commands`. Mission context follows the workspace folders opened through VS Code; the extension has no separate working-directory picker. The reset keybinding is `Ctrl+Shift+Alt+R` (Windows/Linux) or `Cmd+Shift+Alt+R` (macOS).
