# Vendored DSH Computer Use (Next)

This directory is bundled with Codem so the CUA tools work without a local DSH installation.

- Source: `@deepseek-ai/dsh` 0.3.0-rc.3 and the dependency closure actually loaded by the `cua-mcp` profile (110 npm packages, recorded from a runtime import trace).
- Licenses: each vendored package keeps its upstream LICENSE file; DSH packages (`dsh-cua`, `dsh-cua-windows`, `dsh-cua-mcp`, etc.) are MIT, Copyright (c) 2026 DeepSeek. See each package's LICENSE.
- `node.exe`: Microsoft Node runtime from the DSH desktop runtime bundle; see `NODE-LICENSE.txt`.
- Native Windows helper: `node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/` (the upstream `dsh-cua-windows.exe` + required .NET DLLs).
- Entry point: `node.exe node_modules/@deepseek-ai/dsh/lib/bin.js --profile cua-mcp`.
- `src-tauri/src/lib.rs::dsh_cua_mcp_info` resolves this directory from Tauri resources, creates Codem-owned `dsh-cua-home` / `dsh-cua-workspace` under the app data directory, and returns the stdio launch configuration with `DSH_CUA_CONSENT=allow`. Codem's own computer-use `/computer` approval gate still guards `cua_run_code`.
- The upstream MCP server exposes `cua_get_api_reference`, `cua_run_code`, and `cua_reset`; Codem does not modify the CUA implementation.
