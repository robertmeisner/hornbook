# Hornbook guide: Resume delivery after a restart

Startup is off by default. A person can let a project's [continuous pump](pump-continuous.md) resume at the first start of their Linux user manager after a reboot. Linked checkouts share the primary project's entry. Add `--project <folder>` to select another project.

1. Run `hb startup status` to see the current choice without changing anything.
2. Run `hb startup enable` to preview the user, project, login trigger, unit, link and exact command. Check that the Node and hb paths will remain available after reboot. Only a person can apply this with `hb startup enable --yes`.
3. Start a new pump with the settings you want, for example `hb pump --continuous --as codex:coordinator --builds 2 --grooms 1`. Use your own authorized actor. Include `--land` only if you intend automatic continuation to keep approving and landing under the usual rules.
4. Check `hb startup status` again. To cancel future startup, preview `hb startup disable` and confirm with `hb startup disable --yes`. This removes the entry and saved selection. A running pump and its runs continue.

## What comes back

**Waiting** means a new continuous start is needed. A pump already running when you enable startup and a finite job supply no settings. Each successful fresh continuous start replaces the previous choice, even when it has no verifiable account. In that case delivery can continue manually and automatic startup waits.

The lock holder saves the actor, build and groom counts, total limit or landing choice and any explicit lane size, the resolved profile (including the default), account references and identity digests in private user state under `~/.local/state/hornbook/startup`. It saves no credentials or agent session. A login must have access to the same accounts. If a folder, identity or profile changes, check the selection and start a fresh continuous pump. A change to which profile comes first leaves the saved selection intact.

**Stopped manually** persists until a fresh continuous start. Ctrl-C (SIGINT) always stops. An ordinary `kill` (SIGTERM) stops unless logind confirms preparation for shutdown on the current boot at that moment. Missing or ambiguous evidence counts as a stop. A service stop alone proves nothing about shutdown. After abrupt power loss an eligible pump can resume on a new boot. Use disable to cancel startup before a forced kill that cannot be recorded.

Login uses the ordinary pump gates and project lock. Only one pump runs, and a release handover carries on the same work. There is no watchdog or same-boot retry. Start the [monitor](monitor.md#pump-monitor) separately.

## Linux and WSL

Use a systemd user manager version 250 or later. The entry under the user's systemd configuration links into `default.target.wants`. The service tracks the entire process group with `ExitType=cgroup` so a release successor survives. Check the user journal for launch refusals. If registration fails, check the user manager and run status again. Inspect any unrelated or changed entry yourself before retrying.

On WSL, Windows sign-in must also open the chosen distribution as the same Linux user and keep it running. For example, configure a Windows sign-in task yourself to run `wsl.exe --distribution Ubuntu --user alex --exec sleep infinity`, substituting your distribution and user. Verify that the distribution starts its systemd user manager. Hornbook changes neither Windows nor WSL settings. Native Windows and macOS registration are unsupported.
