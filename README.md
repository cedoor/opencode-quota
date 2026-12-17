# opencode-quota

OpenCode Desktop plugin that shows 5-hour and weekly quota for OpenAI and Claude in a titlebar dialog.

## Install

```sh
opencode plugin add github:cedoor/opencode-quota
```

## Requirements

- OpenAI: sign in with ChatGPT in OpenCode (`openai` OAuth login).
- Claude: sign in with Claude Code (`claude auth login`).

## Notes

- Uses unofficial usage endpoints; they may change without notice.
- Quota refreshes when the dialog opens or when you press Refresh.
