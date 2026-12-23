# opencode-quota

OpenCode plugin that shows remaining 5-hour and weekly quotas for OpenAI and Claude.

## Install

```sh
opencode plugin add github:cedoor/opencode-quota
```

## Usage

Run `/quota` in a session. OpenCode shows the current quotas in a form without starting an agent turn or using tokens. OpenCode Desktop also shows a **Quota** button in the title bar.

Agents can read the same quotas with the `quota` tool, available in Code Mode.

## Requirements

- OpenAI: sign in with ChatGPT in OpenCode (`openai` OAuth login).
- Claude: sign in with Claude Code (`claude auth login`).

## Notes

- Uses unofficial usage endpoints; they may change without notice.
- When the Claude Code token in `~/.claude/.credentials.json` has expired, the plugin refreshes it and saves the new tokens to that file, as Claude Code does.
