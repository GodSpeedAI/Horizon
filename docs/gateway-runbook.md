# SEA-Forge gateway and Horizon runtime: operator runbook

This runbook covers the two-account setup for governed approvals: a dedicated SEA-Forge gateway account, a
dedicated Horizon runtime account, and your login, which the coding agents run as. The agents must not be able to
reach the gateway socket or change the code and configuration that the services run.

The values below are for this machine. Anything that differs on another machine comes from the stage and plan output,
not from this file.

## Accounts and who runs what

| Identity | Name on this machine | Used for |
| --- | --- | --- |
| Operator login (your normal login, the agent account) | `<login>` (`id -un`) | `just` recipes, `--check` as a non-root user |
| Gateway service account | `godspeed-sea-forge` | runs `sea-forge-server` |
| Runtime service account | `godspeed-horizon` | runs the Horizon runtime (Bun) |
| Socket group | `godspeed-sock` | the gateway socket is group-readable by this group only |

Your login is in neither service account nor the socket group, and the installer refuses to run if it is. Confirm
your login with `id -un`.

Two rules follow from this:

- **Run the read-only check as your login, without `sudo`,** to test what the agents can reach. The socket test is
  meaningful only then.
- **Run the privileged steps with `sudo`, and always pass `--stage`.** `sudo` replaces `$HOME` with `/root`, so the
  installer looks for the staged bundle under `/root/.cache` unless you give the path.

## What the setup does

- Creates two system accounts, `godspeed-sea-forge` (gateway) and `godspeed-horizon` (runtime), and a shared socket
  group, `godspeed-sock`.
- Copies the SEA-Forge server binary to `/usr/local/lib/godspeed-sea-forge/bin/sea-forge-server` (root-owned, 0755)
  after verifying its sha256.
- Copies Bun to `/usr/local/lib/godspeed-horizon/bin/bun` (root-owned, 0755) after verifying its sha256.
- Copies the SEA-Forge CLI (0.6.0 or later, which provides `receipt-relay`) to `/usr/local/lib/godspeed-horizon/bin/sea-forge` (root-owned, 0755) after verifying its sha256 (`--relay`, `--relay-sha256`). The runtime unit sets `COGNATE_SEA_FORGE_RECEIPT_RELAY` to that path and `COGNATE_SEA_FORGE_SERVER_UID` to the gateway account's uid, read with `id -u` at stage time (staging fails if the account does not exist). Cognate refuses the relay unless every directory up to `/` is root-owned and not group/other-writable; the installer checks that on apply and in `--check`.
- Deploys a root-owned copy of the Horizon runtime tree to `/opt/godspeed-horizon`, checked against a manifest.
  Agents cannot edit it. Changing Horizon's code means redeploying.
- Renders the gateway's `server.yaml` from a template, using the uid of `godspeed-horizon` read at install time, and
  places `policy.yaml`.
- Writes the two systemd units to `/etc/systemd/system`. It installs them but does not start them.

Nothing runs privileged commands by itself. The only privileged step is the `sudo` command you run.

## Current values on this machine

| Item | Value |
| --- | --- |
| SEA-Forge server 0.14.4 (from the release archive, see `docs/IGNITION.md` step 4) | `$SEA_FORGE_BIN` |
| SEA-Forge sha256 | `dd8631f52214f66a44ee06d6c2dc266d07ded218d874fee8a362bbf0e831b14d` |
| Bun binary (used as `~/.local/bin/bun`, resolves to the nub path) | `$BUN` |
| Bun sha256 (Bun 1.4.0) | `33d56b070be6a9e3da0ab013038b43d1645d0534ca811ecdba4472599117eb4b` |
| SEA-Forge CLI 0.6.0 (provides `receipt-relay`) | `$RELAY` |
| Relay sha256 | from the `SHA256SUMS` of the release you verified; `sha256sum "$RELAY"` must equal it |
| Stage directory | `$STAGE` |
| Stage digest | printed by `just gateway-stage`; the value from before the snapshot change (`3e714a19...`) is no longer valid |
| Socket | `/run/godspeed-sea-forge/sea-forge.sock` (group `godspeed-sock`, mode 0660) |
| Gateway root (config and state) | `/var/lib/godspeed-sea-forge` |

The stage digest changes whenever you run `just gateway-stage`. The `sudo` command must use the digest printed by the
latest `just gateway-stage`. Recompute a binary's hash with `sha256sum <path>` if you rebuild or upgrade it.

RealityTrace is used by the runtime. The unit points at `/usr/local/lib/godspeed-horizon/bin/realitytrace`, which must be
a root-owned copy (the agents must not be able to replace it). Install it once, as root, and check the hash:

```bash
sudo install -o root -g root -m 0755 "$(readlink -f "$(command -v realitytrace)")" /usr/local/lib/godspeed-horizon/bin/realitytrace
sha256sum /usr/local/lib/godspeed-horizon/bin/realitytrace
```

Use the released `realitytrace 0.7.0` (x86_64 Linux), sha256 `b6adde3f766bdf9b18ac13241275e5a25d2a0322f6a19aa78e2e254c9691450e`. The
installer check reports it as `ok` once present. Upgrading RealityTrace means repeating the install and restarting the runtime.

## Steps

Set these once in your login shell. The variables expand before `sudo` runs, so the root step gets the real paths:

```bash
export STAGE="$HOME/.cache/godspeed/gateway-stage"
export SEA_FORGE_BIN="<unpacked sea-forge 0.14.4 archive>/sea-forge-server"
export BUN="$HOME/.local/bin/bun"
export RELAY="<path to the checksum-verified sea-forge 0.14.4 CLI>"
```

1. Stage the bundle, which is unprivileged:

   ```bash
   just gateway-stage
   ```

   Note the `bundle digest` it prints. That is the value for `--expect-stage-sha256` below.

2. Dry run, which changes nothing and prints the full plan:

   ```bash
   scripts/install-sea-forge-gateway.sh --dry-run
   ```

   The output ends with the `sudo` command to run. Use that output rather than an older copy of this file.

3. Apply, as root. You run this yourself, and sudo asks for your password:

   ```bash
   sudo scripts/install-sea-forge-gateway.sh --authorize-privileged \
     --stage "$STAGE" \
     --binary "$SEA_FORGE_BIN" \
     --sha256 dd8631f52214f66a44ee06d6c2dc266d07ded218d874fee8a362bbf0e831b14d \
     --replace-binary \
     --bun "$BUN" \
     --bun-sha256 33d56b070be6a9e3da0ab013038b43d1645d0534ca811ecdba4472599117eb4b \
     --relay "$RELAY" \
     --relay-sha256 <sha256 of $RELAY> \
     --expect-stage-sha256 "$STAGE_DIGEST"
   ```

   As root the installer first copies the stage, `--binary`, `--bun` and `--relay` into a private `mktemp -d` under `/run` (or
   `/root`), removed on exit. Digest, manifest and hash checks and every install step read only that copy, so an agent
   changing the stage or the binaries while it runs has no effect. The digest covers every regular file in the stage
   outside `runtime/`, plus `runtime-manifest.sha256` and `runtime-symlinks.tsv` (every directory and symlink), which pin `runtime/` exactly.
   As root, set no `HORIZON_GATEWAY_*` variable and pass `--stage`; `--verify-only` cannot be combined with `--authorize-privileged`.
   The installer applies only plan rows that match its own fixed table (paths, accounts, owner, group, mode); a plan staged with other values (a development layout or `HORIZON_GATEWAY_ROOT`) is refused with `not in the installer's fixed table`.
   `just gateway-stage` clears the stage directory first (it refuses a non-empty directory that has no `plan.tsv`).

   To run the same snapshot and checks without root and without installing anything:

   ```bash
   scripts/install-sea-forge-gateway.sh --verify-only --stage "$STAGE" --binary "$SEA_FORGE_BIN" --sha256 <hex> \
     --bun "$BUN" --bun-sha256 <hex> --relay "$RELAY" --relay-sha256 <hex> --expect-stage-sha256 "$STAGE_DIGEST"
   ```

   It ends with `verify-only: ok` or a `refusing:` line.

   `--replace-binary` keeps the old gateway binary as `*.replaced-<UTC>`. The installer applies the plan rows in order
   and stops at the first failing row. Rerunning the same command is safe. Every step is idempotent, and an existing
   file that differs is kept as a sidecar (`*.generated-<UTC>`, `*.replaced-<UTC>`, or `*.previous-<UTC>`).

4. Check, read-only. Run it as your login first, then as root:

   ```bash
   scripts/install-sea-forge-gateway.sh --check --stage "$STAGE"
   sudo scripts/install-sea-forge-gateway.sh --check --stage "$STAGE"
   ```

   The check ends with `check: ok` or `check: N problem(s)`. The lines read:

   - `ok`: matches the expectation.
   - `note`: informational. Some notes are expected (see below).
   - `UNVERIFIED`: the login cannot see the path, because `/var/lib/godspeed-sea-forge` is closed to other accounts. Run
     the check as root to confirm these.
   - `BAD` or `FAIL`: a real problem.

5. Reload systemd and restart both services, in this order:

   ```bash
   sudo systemctl daemon-reload
   sudo systemctl restart godspeed-sea-forge.service
   sudo systemctl restart godspeed-horizon.service
   ```

   Confirm they are up:

   ```bash
   systemctl is-active godspeed-sea-forge.service godspeed-horizon.service
   journalctl -u godspeed-sea-forge.service -n 5 --no-pager
   ```

   The gateway log should include `server listening on /run/godspeed-sea-forge/sea-forge.sock`.

   Check that the installed server is 0.14.4. The server prints no version, and an older one runs normally but does not
   refuse a step marked done on a case that has changed:

   ```bash
   sha256sum /usr/local/lib/godspeed-sea-forge/bin/sea-forge-server   # the "SEA-Forge sha256" above
   ```

6. Confirm the containment. Run this as your login, without `sudo`:

   ```bash
   ls /run/godspeed-sea-forge/sea-forge.sock
   ```

   Expect `Permission denied`. The directory is `godspeed-sea-forge:godspeed-sock 750`, and your login is in neither.
   The check reports the same thing as `ok agent cannot reach the socket path (permission denied, expected)`.

7. Confirm the config files cannot be replaced by the gateway. This step runs inside the gateway's mount namespace, where
   the read-only binds apply:

   ```bash
   PID=$(systemctl show -p MainPID --value godspeed-sea-forge.service)
   sudo nsenter -t "$PID" -m -- mv /var/lib/godspeed-sea-forge/policy.yaml /var/lib/godspeed-sea-forge/policy.yaml.test
   ```

   Expect `Device or resource busy`, and the file must still be in place afterwards. A plain
   `sudo -u godspeed-sea-forge mv` does not test this, because it runs outside the service's namespace.

## Opening the desk

The service has no terminal, and codes are never written to a file or a log. To see them, run this in your own terminal:

```bash
horizon-terminal
```

It asks for your sudo password, because only the runtime account may open its socket (`/run/godspeed-horizon/terminal.sock`,
in a 0700 folder that systemd creates). It shows a new pairing code to type at `http://127.0.0.1:4319/desk`. Leave it open while
you use the desk: an action that needs your confirmation shows a code there, and you confirm by typing it back in the same
terminal. Then press the button on the desk again. One terminal can be attached at a time.

## Expected check results after a complete apply

- All accounts, group memberships, and root-owned directories are `ok`.
- `/var/lib/godspeed-sea-forge` is `godspeed-sea-forge:godspeed-sea-forge 711`. The gateway enforces this on every
  start. See [The gateway root mode](#the-gateway-root-mode).
- `server.yaml`, `policy.yaml`, and `status.json` are `root:godspeed-sock 0640`.
- `realitytrace/data` and `realitytrace/state` are gateway-owned, 0700.
- `/usr/local/lib/godspeed-horizon/bin/realitytrace` is reported as absent. That note is expected.
- The socket test as root is a note, not a result. Root connects to any socket, so only the login's test counts.

## Why things are set this way

### The gateway root mode

The gateway's own hardening sets its state root to 0711 on every start (the root is in its traverse list). The
installer therefore expects 711. An earlier version expected 1700 with the sticky bit. That expectation could not hold,
because the gateway resets the mode on each restart.

The sticky bit also never protected the config files from the gateway. A directory's owner may remove or rename any
entry in it, sticky or not, and the gateway owns `/var/lib/godspeed-sea-forge`. The read-only binds in the unit (below)
are what block replacement.

### Config files and the read-only binds

`server.yaml` and `policy.yaml` are root-owned, 0640, group `godspeed-sock`. The gateway unit adds
`ReadOnlyPaths=` for both files, which bind-mounts each one read-only inside the gateway's namespace. A mount point
cannot be renamed or unlinked, so the gateway cannot replace them. Step 7 verifies this on the live system.

### The socket test under `--check`

The socket test runs as whichever login invokes the check. Under `sudo` that is root, which can connect to any socket,
so the check reports a note there instead of a result. As your login, the check reports the denial for the socket path.

## Troubleshooting

- **`no staged bundle at /root/.cache/godspeed/gateway-stage`.** You ran the installer with `sudo` and no `--stage`. Add
  `--stage "$STAGE"`.
- **A `MISSING` line after apply.** The apply stopped before that row. Rerun the same `sudo` command and read the last lines
  of its output.
- **`BAD` on `/var/lib/godspeed-sea-forge` mode.** The gateway restarted and enforced 711. Run the apply, which expects 711,
  or re-stage if the expectation changed.
- **`Socket check skipped: python3 missing`.** The check uses `python3` to test the socket. Install it, or verify containment
  by hand (step 6).
- **`refusing: runtime files differ from the manifest`** (lines `<` are listed, `>` are present): the staged `runtime/` has
  an unlisted, missing or changed file. **`runtime directories differ`**, **`runtime symlinks differ`**, **`runtime path or symlink target with a newline`**, **`absolute symlink`**, **`escapes the runtime tree`**:
  a link was added, retargeted or points outside the tree. **`non-regular entry`**: a device, fifo, socket or (outside
  `runtime/`) symlink is in the stage. All mean the stage was altered or is stale. Do not apply; re-run `just gateway-stage`
  and review the new plan. **`is a symlink`** for `--binary`/`--bun`/`--relay`: pass the resolved path (`readlink -f`).
- **Stage digest mismatch.** You re-ran `just gateway-stage` after the dry run. Use the new digest in `--expect-stage-sha256`.
- **Refused: invoking login is in the socket group or a service account.** Your login must not be in `godspeed-sock`, and
  must not be a service account. Remove that membership and re-stage.

## Rollback

Rollback is a manual, owner-run step. Stop the services first:

```bash
sudo systemctl disable --now godspeed-sea-forge.service godspeed-horizon.service
sudo rm -f /etc/systemd/system/godspeed-sea-forge.service /etc/systemd/system/godspeed-horizon.service
sudo rm -f /etc/tmpfiles.d/godspeed-sea-forge.conf
sudo systemctl daemon-reload
```

Back up `/var/lib/godspeed-sea-forge/policy.yaml` and any evidence you want to keep before removing the state
directories. Then remove `/run/godspeed-sea-forge`, `/var/lib/godspeed-sea-forge`, `/opt/godspeed-horizon`, and the
root-owned binary, Bun and relay copies under `/usr/local/lib/godspeed-*`. Finally remove the accounts with `userdel` and the
socket group with `groupdel`. The installer header lists the same steps.

## Known open items

- Verified on this machine: step 7 (the gateway cannot replace `policy.yaml`: `Device or resource busy`, file kept), and the
  runtime reaching the gateway socket (`/desk/approvals` returns 200 and lists from SEA-Forge).
- Not yet done: the live approve and reject round-trip. It needs a real request waiting for a decision, and the operator
  decides when to create one. Afterwards, confirm SEA-Forge records the operator identity.
- The socket check depends on `python3`.
