# pi-morph-compact

Use [Morph Compact](https://docs.morphllm.com/sdk/components/compact) instead of Pi's built-in session compactor. If Morph is unavailable or no API key is configured, Pi's native compactor is used automatically.

## Install

```sh
pi install git:github.com/L0stInFades/pi-morph-compact@v0.1.0
```

Set your own Morph API key and start Pi:

```sh
export MORPH_API_KEY="your-morph-api-key"
pi
```

Add the export to your shell profile if you want it to persist. On macOS, the extension also recognizes a Keychain generic password with service name `com.morphllm.pi-compact`.

## Configuration

`MORPH_COMPACT_RATIO` controls the requested output/input token ratio. It defaults to `0.5` and accepts values from `0.05` through `1`.

```sh
export MORPH_COMPACT_RATIO=0.5
```

## Behavior

- Hooks Pi's `session_before_compact` event.
- Preserves message, tool, previous-summary, and file-operation context.
- Falls back to Pi's native compactor on missing credentials or Morph errors.
- Sends compacted session content to Morph's API; review Morph's data terms before use.

## Test

```sh
npm test
```

## License

MIT
