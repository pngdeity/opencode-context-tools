# @pngdeity/opencode-context-tools

OpenCode V2 plugin providing agent-callable context window inspection (`context_report`), compaction (`context_compact`), and a rubric-gated `session.hook("context")` compaction reminder.

## Installation

```bash
opencode plugin add @pngdeity/opencode-context-tools
```

## Configuration

Configure via plugin `options` in `opencode.jsonc` or via `$XDG_CONFIG_HOME/opencode/context.jsonc`:

```jsonc
{
  "plugins": [
    {
      "package": "@pngdeity/opencode-context-tools",
      "options": {
        "compactFloor": 0
      }
    }
  ]
}
```

Set `CONTEXT_TOOLS_DISABLE=1` in the environment to disable the plugin.
