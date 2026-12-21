# PC Use desktop safety implementation plan

- [x] Cover old, reviewed and disabled input rules, trust, revocation and persistence in test/control.test.cjs. Migrate legacy rules in control.cjs and expose an explicit owner decision via main.cjs and ui/app.js.
- [x] Test cancellation with mocked subprocesses in test/input.test.cjs. Pass the abort signal through main.cjs and input.cjs. Release held buttons on abort.
- [x] Test shortcut registration failure and pause in the Electron harness. Register on readiness, display availability and clean up at quit.
- [x] Run npm test, go test ./... and the Xvfb desktop harness. Document unsupported platforms and residual risks.
