# Repository Guidelines

## Project Structure & Module Organization

- `rokusai.py` is the cross-platform entry point, local HTTP server, PC/SC transport, packet validation, and device-update workflow.
- `web/` contains the browser UI (`index.html`, `app.js`, and `style.css`). Keep browser-only image processing and presentation logic there.
- `tests/test_rokusai.py` contains unit tests for ATR validation, packet construction, transfer timing, error handling, and retry behavior.
- `README.md` documents supported hardware, operation, troubleshooting, and development. Runtime `rokusai-*.log` files are intentionally ignored.

## Build, Test, and Development Commands

No build step or third-party Python package is required. From the repository root:

Windows PowerShell:

```powershell
python .\rokusai.py
python -m unittest discover -s tests -v
```

macOS/Linux:

```bash
python3 ./rokusai.py
python3 -m unittest discover -s tests -v
```

The first command starts the local UI at `http://127.0.0.1:18764` and requires a supported PC/SC reader for hardware use. The second runs the complete offline test suite; tests mock device exchanges and do not require NFC hardware.

## Coding Style & Naming Conventions

Use Python 3.10+ with 4-space indentation, lowercase `snake_case` functions and variables, and uppercase constants (for example, `PROFILES` and `READER`). Match the existing compact standard-library style and preserve protocol byte layouts exactly. JavaScript uses the existing browser-side style; keep UI selectors and API paths consistent with `web/index.html` and the Python handler. No formatter or linter is configured, so review diffs carefully and avoid unrelated reformatting.

## Testing Guidelines

Tests use `unittest` and are named `test_*.py` with methods named `test_<behavior>`. Add regression coverage for protocol, validation, timing, and failure-path changes. Run the full discovery command before submitting changes; hardware-dependent behavior should be isolated behind mocks.

## Commit & Pull Request Guidelines

Existing commits are short, sentence-style summaries such as `First commit.` Keep messages concise and describe the change directly. Pull requests should explain user-visible and hardware/protocol impact, include test commands and results, call out Windows/device assumptions, and include screenshots for meaningful web UI changes. Never commit logs, credentials, or device-specific identifiers.

## Security & Configuration Tips

The server is intentionally bound to loopback. Preserve its host/origin checks and validate all device payloads before transmission. Treat generated logs as potentially sensitive because they can contain hardware communication details.
