# AI Desktop

A macOS app that drives the official `claude`, `codex`, `opencode` and `agy` CLIs. This is the step 1 prototype: login status and one terminal. See [docs/plan.md](docs/plan.md).

## Run

Needs Node 22 and pnpm.

```bash
pnpm install
```

```bash
pnpm start
```

## Check

```bash
pnpm test
```

```bash
pnpm smoke
```

`pnpm smoke` opens the app as Finder would, reads the four statuses, opens the Claude terminal, presses an arrow key and stops it. It signs in to nothing and sends no prompt.
