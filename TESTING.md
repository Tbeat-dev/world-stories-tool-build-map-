# Tests

Run the Node.js unit suite:

```bash
npm test
```

Install the Chromium browser once per machine, then run the in-app Self-Test and
the viewport model-loading smoke test in headless Chromium:

```bash
npm run test:selftest:setup
npm run test:selftest
```

The browser suite opens the editor, selects the Console panel, clicks **Run
Self-Test**, and fails if any of the 156 cases fail or if the default library
model cannot load in the Three.js viewport. The Open World cases include
100,000-object Outliner virtualization and indexed search. The suite uses
SwiftShader so it can run without a hardware GPU.

Production checks:

```bash
npm run lint
npm run build
```
