# pi-morph-compact

Use [Morph Compact](https://docs.morphllm.com/sdk/components/compact) instead of Pi's built-in session compactor. If Morph is unavailable or no API key is configured, Pi's native compactor is used automatically.

## Install

```sh
pi install git:github.com/L0stInFades/pi-morph-compact@v0.2.0
```

Start Pi, then enter this command:

```text
/login morph-compact
```

Pi uses a masked prompt and saves the key in its user credential store. This works the same way on Windows, macOS, and Linux, and the key is not added to the conversation.

Alternatively, set an environment variable before starting Pi:

```sh
export MORPH_API_KEY="your-morph-api-key"
pi
```

On macOS, the extension also recognizes a Keychain generic password with service name `com.morphllm.pi-compact`.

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
