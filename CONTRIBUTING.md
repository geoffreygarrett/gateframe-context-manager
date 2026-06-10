# Contributing to Gateframe Context Manager

Thank you for your interest in contributing!

This project is a fork of [`@tarquinen/opencode-dcp`](https://github.com/Tarquinen/opencode-dynamic-context-pruning) and is licensed under the **GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later)**.

## License and Contributions

By submitting a Pull Request, you agree that your contributions are licensed under **AGPL-3.0-or-later**, the same license as the project ("inbound = outbound"). You retain copyright to your contributions.

## Getting Started

1. Fork the repository.
2. Create a feature branch.
3. Implement your changes with tests (`npm test` must pass).
4. Run `npm run typecheck` and `npm run format`.
5. Submit a Pull Request.

## Development

```bash
npm install
npm test             # node:test suite
npm run typecheck    # tsc --noEmit
npm run build        # bundle to dist/
npm run deploy:local # install the built plugin into ~/.config/opencode/plugins/
```

We look forward to your contributions!
