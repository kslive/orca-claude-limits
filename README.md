**English** · [Russian](README.ru.md)

![Claude Limits for Orca. Three of four example profiles are available, with a countdown to the next reset.](assets/cover.png)

# Claude Limits for Orca

**Check when a Claude profile will be available again.** The status bar shows how many profiles are ready. Open the panel for the next reset, recent usage and a weekly bar for each profile.

[Install](#install) · [Language](#language) · [Connect a profile](#connect-a-profile) · [Optional OMP integration](#optional-omp-integration) · [Requests and privacy](#requests-and-privacy)

## Read the two windows

A profile can have room left this week and still hit its five-hour limit. The panel separates those windows and counts down to the next known reset. When a previously limited profile accepts a request again, Orca can show a notification.

![Four fictional profiles with recent usage below their names and weekly usage bars on the right.](assets/detail.png)

The bar shows the percentage **used**. The plugin displays what the response headers report. Some responses omit a window or a reset time.

## Language

Click **EN** or **RU** next to the panel title. **Match Orca** follows the app language, with English for other locales. You can also select English or Russian in **Settings → Plugins → Claude Limits**. The language setting applies to this plugin on this Mac. It leaves your own content unchanged.

*All screenshots show fictional data.*

## Install

You need **Orca 1.4.291 or later** on macOS, the Orca CLI and a compatible Claude OAuth token already stored as a generic password in macOS Keychain. OMP is optional.

Copy the repository’s clone URL from **Code** on GitHub. Run the first line, paste the URL at the prompt, then run the second line.

```sh
printf 'Git URL  ' && read -r repo
orca plugin install "$repo" --ref v1.1.0 --json
```

Review the publisher and access in Orca’s response. If you accept them, run its approval command. Keep credentials out of the URL.

## Connect a profile

A fresh installation has **zero profiles**. It makes no usage probes until you configure one.

1. Open [accounts.example.json](accounts.example.json). Save a copy as `~/.config/orca-claude-limits/accounts.json`, creating the parent directory if necessary.
2. Set `keychain.service` and `keychain.account` to the names of an existing generic password item. Only the names belong in this file. Keep the token itself in Keychain.
3. Pick a stable, unique `id` and a short display `label`. Add another object for each additional profile. A short `note` is optional.
4. Restart the plugin in Orca, or run `orca plugin restart` with the key shown by `orca plugin list --json`. Open **Claude Limits**.

The file is local to this Mac. Duplicate IDs, duplicate Keychain references and unknown fields cause the whole list to be rejected. Check the example and restart after correcting the file.

## Optional OMP integration

The [OMP extension](omp/claude-limits.ts) can reuse usage headers from Claude responses while you work. From a reviewed checkout, copy it into your OMP extensions directory and restart OMP.

```sh
mkdir -p "$HOME/.omp/agent/extensions"
cp -n omp/claude-limits.ts "$HOME/.omp/agent/extensions/claude-limits.ts"
```

The extension uses the `ANTHROPIC_OAUTH_TOKEN` already present in the OMP process to match observations to a profile. It does nothing when that value is absent. The copy command leaves an existing extension untouched.

## Requests and privacy

- **Active checks use quota.** Each probe sends a fixed, short message to Anthropic’s Messages API with a one-token output limit. An accepted request can consume usage. The plugin does not include your workspace or chat contents in the probe.
- **Check frequency.** Choose 15, 30 or 60 minutes, or manual refresh. Manual mode turns off the regular interval. Startup, stale data on panel open, a reset or an OMP rate-limit signal can still trigger checks.
- **Local state.** The trusted worker reads the configured Keychain items and stores usage snapshots and recent status in Orca’s plugin storage. The optional extension writes selected rate-limit headers, timestamps and status to `~/.cache/orca-claude-limits/` under a truncated token hash. Treat those files as private.
- **Access.** The manifest requests the plugin’s settings, storage and notifications. The Node worker also uses macOS Keychain, the local filesystem and outbound HTTPS. Credentials stay out of the panel and cache.

This is an independent integration. Header formats and token compatibility can change. If a check fails, confirm that the selected Keychain entry is available and that the credential is allowed to use the service.

[Development and updates](DEVELOPMENT.md) · [Manifest](orca-plugin.json) · [Profile example](accounts.example.json) · [MIT license](LICENSE)

Includes [Geist](licenses/Geist.txt) and [Lucide](licenses/Lucide.txt).
