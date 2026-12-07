# @lablens/cli

The LabLens command-line recorder.

Record a lab session as you work through it, and let the mentor watch for
mistakes, give hints, and write up what happened at the end.

## Install

```bash
npm install -g @lablens/cli
```

## Use

```bash
lablens init      # choose a server, store a token, answer the consent question
lablens record    # record a lab session
lablens report <session>  # fetch the report for a session
lablens doctor    # check that everything is wired up
lablens seed      # load the demo classroom into a server
```

`lablens init` is the one to run first. It asks three questions — which
server, which token, and whether sessions may be sent to an AI provider — and
saves the answers so that the other commands need no arguments.

`lablens doctor` is the one to run when something is not working. It checks
the Node version, the saved configuration, the token, the consent record, the
configuration directory and the server, and says which one is broken.

## Privacy

Credentials are replaced with placeholders before anything leaves the
machine. Nothing is sent to an AI provider unless you agreed to it, and
`--no-ai` keeps a single session local even after you have agreed. You can
change your mind by deleting `~/.config/lablens/consent.json`.

## Documentation

See the [LabLens repository](https://github.com/lablens/lablens#readme) for
the full documentation, the architecture, and a three-minute demo script.

## License

MIT
