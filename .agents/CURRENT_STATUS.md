# Current status

**Status revision:** 63

**Stage:** SEA-Forge#141 Lane A (S1+S2+S3) Horizon ingress: canonical WebAuthn dedupe, restart generation restore, desk passkey enrolment + operator authorizer, headless bootstrap redeem (lane ticket/141-horizon-ingress, local commits only)

**Summary:** #141 Lane A (S1+S2+S3 only; S4/S5/S8 are the follow-on lane in this repo). (S1) Deleted Horizon src/remote/webauthn.ts and cbor.ts (cbor was byte-identical to canonical); pairing.ts is now a thin wrapper over canonical @godspeedai/cognate-identity 0.24.0 Pairing/ChallengeStore preserving Horizon's device-ledger generation counter, the panel-retained secret, and invite() under the same generation; enrolment verification switched from the local verifyAssertion copy to canonical (cross-origin ceremonies now refused). (S2/R6) RemoteController.start restores the pairing generation exactly from a still-active phone device row (fresh link still issued) instead of bump-on-start, so phone sessions survive daemon restart; with no active phone it starts above every stored generation; revoked rows stay revoked; refresh/stop semantics unchanged for phones. Role (R7): RemoteDevice gains additive role field (old rows default device via roleOf); refresh/stop revoke phone-role only so operator credentials survive; the enrolment commit keeps operator credentials (enrolDevice + selective phone revocation) when any operator-role device exists, legacy replaceDevices path otherwise. (S3a) POST /desk/passkey/enroll/{options,finish} on the desk listener, behind the central paired-cookie gate, at the localhost origin/rpId, enrols the desktop operator via canonical enrolDevice and records role=operator; minimal enrol button on the legacy remote panel page. (S3b) With no phone controller, an operator-role passkey session may use pair/pending + pair/authorize (same digest+UV confirmWithProof path; approval records authorizer_role=operator) and pair/finish holds the first phone for it instead of no_controller; non-operator assertions unchanged; production phone enrolment still refused without a wired P3 authority (R9). (S3c) POST /m/api/bootstrap/redeem (pre-session) + /finish and GET /m/pair-bootstrap consume the godspeed pair --bootstrap file (RemoteDeps.bootstrapFile, else HORIZON_BOOTSTRAP_FILE): hex-decode token, SHA-256, constant-time compare with verifier_sha256, expiry, operator/tenant match against the configured mapping (typed bootstrap_invalid/bootstrap_expired/bootstrap_mismatch/bootstrap_absent), file deleted single-use at redeem, then enrolDevice role=operator with __Host-hz_remote cookie. Census: the five new routes are named as non-operation routes in operations.yaml only (no operation rows or enforcement flips — that is S8 follow-on). Gateway apply safeguards carried forward from rev61 unchanged: pending owner sudo apply of stage eeeba1842d6493a42ac21722cb6ce18460163c4c824861a87a9cd66e51da9418 (gateway-stage-task0), expected ledger-trust fingerprint 98d523b70f539fd0a1f099e880cb5aa3ed47e8aea41b57bfb5bf134f4c867177, server sha256 5fbf40f1f70ec713182bcfc1c542741ff9ebdb1f13ea29a8f770edc1e8c175d1, relay sha256 d82fa5deb413097437f2ec89c5b244f118737ded1c86fbf22cd3cd6f0c1c010c, bun sha256 33d56b070be6a9e3da0ab013038b43d1645d0534ca811ecdba4472599117eb4b; STOP if the printed fingerprint differs (key rotated) and keep live server.yaml key_id sea-forge-gateway-v1 authoritative.

**Verified:**

- Local (bun 1.4.0): tsc --noEmit clean; bun run check ok; check-route-census ok (76 answered routes); targeted suites remote-webauthn + remote-pairing + remote-controller + remote-enrollment + remote-enrollment-paired + remote-sessions + remote-bootstrap + remote-operator-enroll + identity-contract -> 187 pass / 0 fail (2703 expect() calls); desk-pairing + pending-confirmations + pending-terminal-atomic + workspace-onboarding -> 45 pass / 0 fail
- Red first (by construction of the flipped/new tests): remote-pairing restart test previously expected bump-on-start generation floor+1, now asserts exact restore; new desk-enrol, first-phone-via-operator, bootstrap redeem/replay/expiry/mismatch and restart-persistence tests fail against the pre-change tree (routes and role field absent, no_controller on first phone)
- Remote rb.sh job 20261212-191326-c8e6e3 (worker bun, commit 4018cc3, domain symlink recreated in-job): bun install --frozen-lockfile, tsc via bun (worker has no node; direct .bin/tsc shebang failed exit 127 in job 20261212-191316-c79046), bun run check ok, census ok, same nine suites 187 pass / 0 fail; exit 0; rb.sh status --check-current exit 0 fresh
- Source scans updated for the new designated writers (NE-68): enrolDevice( sites are exactly src/app.ts (desk enrol) and src/remote/server.ts (bootstrap + operator-preserving commit); replaceDevices( remains server.ts only

**Limits:**

- Live passkey/tailnet legs NOT_RUN: no real phone/desk authenticator, no tailscale serve origin, no godspeed pair --bootstrap binary mint observed end to end (SEA S7 lane contract consumed as specified: verifier_sha256/expiry/operator/tenant file, HORIZON_BOOTSTRAP_FILE override); all WebAuthn proof is via the software-authenticator seam
- S4 (device P2 UV Decide), S5 (/workbench operator proxy) and S8 (catalog operation rows incl. refused_today flips) NOT started — follow-on lane in this repo per coordinator scope; the five new routes are census-named as non-operation routes only so identity-contract stays green meanwhile
- Staged install NOT_RUN (carried): no sudo, no /run/godspeed-sea-forge or /var/lib/godspeed-sea-forge writes, no systemd changes in this lane
- Worktree remote-build mode strips the tracked domain -> .sea/interaction symlink before sync (carried): the job recreated it (`ln -sfn .sea/interaction domain`) and the local worktree link was restored after each rb.sh run
- Existing untracked .sea/interaction/interaction (a self-referential symlink present since lane setup) is left untouched and not committed (carried)
- rpId split by design: a localhost desk credential cannot assert at a tailnet rpId (and vice versa); the operator enrols at each rpId he needs via enrolDevice, which keeps other credentials
- R7 refresh reading: coordinator summary said 'refresh scope unchanged (enrolment only)'; implemented as revoke phone-role only on refresh/stop (notes R7 explicit rule) so desk/bootstrap operator credentials survive a QR refresh — flagged for coordinator confirmation

**Next:** Coordinator: route the local lane commit (4018cc3, this rev63 status) into the #141 merge sequence; nothing pushed from this lane. Follow-on lane in this repo: S4 device P2 UV Decide, S5 /workbench proxy, S8 catalog operation rows for the routes named here as non-operation. Owner: pending sudo gateway apply per safeguards in the summary remains the live-leg prerequisite.

**Evidence:**

- src/remote/pairing.ts
- src/remote/server.ts
- src/remote/enrollment.ts
- src/remote/settings.ts
- src/capabilities/remote-records.ts
- src/app.ts
- src/remote/panel.ts
- src/remote/phone.ts
- contracts/identity/v1/operations.yaml
- test/remote-bootstrap.test.ts
- test/remote-operator-enroll.test.ts
- test/remote-pairing.test.ts
