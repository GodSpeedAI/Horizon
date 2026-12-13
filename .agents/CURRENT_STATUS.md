# Current status

**Status revision:** 66

**Stage:** SEA-Forge#117 Horizon lane: gateway uid bound to the provisioned account (D5) and subordinate uid/gid range provisioned and checked (D2) (ticket/117-gateway-principals)

**Summary:** #117 Horizon lane. D5: gatewayUidOf resolves the SEA-Forge server uid from the provisioned account (godspeed-sea-forge or HORIZON_GATEWAY_ACCOUNT) via id -u, never a constant or the operator's uid; HORIZON_GATEWAY_UID is now only an assertion and must equal the account's uid or staging fails; an unresolvable account fails closed with a clear error; COGNATE_SEA_FORGE_SERVER_UID is written from the resolved value. D2: the installer's gateway account row also provisions a 65536-id range in /etc/subuid and /etc/subgid (usermod --add-subuids/--add-subgids, next free block at or above 100000, only when the account has none, never editing other accounts' lines; idempotent), and --check / just gateway-check verifies both ranges (>= 65536 ids) and that newuidmap/newgidmap are installed. No plan-table change. Nothing applied: no sudo and no /etc change on this machine. Gateway apply safeguards carried forward from rev61 unchanged: pending owner sudo apply of stage eeeba1842d6493a42ac21722cb6ce18460163c4c824861a87a9cd66e51da9418 (gateway-stage-task0), expected ledger-trust fingerprint 98d523b70f539fd0a1f099e880cb5aa3ed47e8aea41b57bfb5bf134f4c867177, server sha256 5fbf40f1f70ec713182bcfc1c542741ff9ebdb1f13ea29a8f770edc1e8c175d1, relay sha256 d82fa5deb413097437f2ec89c5b244f118737ded1c86fbf22cd3cd6f0c1c010c, bun sha256 33d56b070be6a9e3da0ab013038b43d1645d0534ca811ecdba4472599117eb4b; STOP if the printed fingerprint differs (key rotated) and keep live server.yaml key_id sea-forge-gateway-v1 authoritative.

**Verified:**

- Red-first unit tests: gatewayUidOf resolved / mismatched override / unresolvable (injected lookup) in test/gateway-setup.test.ts; installer subid tests (provision, idempotent, untouched other lines, dry-run, --check with and without newuidmap/newgidmap, seam inert without INSTALLER_TEST_MODE) in test/gateway-installer.test.ts
- Local (bun 1.4.0): tsc clean; gateway-installer + gateway-setup suites 125 pass / 0 fail

**Limits:**

- Real sudo apply of the subordinate range NOT_RUN (no sudo here; /etc untouched); usermod --add-subuids path is exercised only through the dry-run text, the test seam appends directly
- Existing owner stage/apply safeguards carry forward unchanged

**Next:** Hosted CI and CodeRabbit on the PR; owner re-runs the installer (sudo) on the real host to provision the range, then just gateway-check. Not merged.

**Evidence:**

- scripts/gateway-setup.ts
- scripts/install-sea-forge-gateway.sh
- test/gateway-setup.test.ts
- test/gateway-installer.test.ts
