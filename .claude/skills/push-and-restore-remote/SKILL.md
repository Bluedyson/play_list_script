---
name: push-and-restore-remote
description: Use when you need to push code to an alternate Git remote (GitHub mirror, secondary repo) as a one-time sync while keeping the original origin intact — symptoms include needing to temporarily push somewhere without permanently altering git config
---

# Push and Restore Remote

## Overview
Temporarily add an alternate Git remote, push with GPG signing, then remove it to leave the original `origin` config intact.

## When to Use
- You need to push to a secondary remote (GitHub, mirror) without changing the project's `origin`
- The push is a one-time sync, not a permanent dual-remote setup
- GPG commit signing is already configured and should be used

## Workflow

```bash
# 1. Verify clean state and GPG key
git status
git config --get user.signingkey
gpg --list-secret-keys <key-id>

# 2. Add temporary remote
git remote add temp-target <remote-url>

# 3. Push current branch
git push temp-target <branch>

# 4. Remove temporary remote
git remote remove temp-target

# 5. Verify restoration
git remote -v
```

## Common Mistakes
- **Changing `origin` URL** instead of adding a separate remote — permanently alters project config
- **Forgetting step 4** — leaves stale remotes in `.git/config`
- **Skipping step 5** — no verification that origin is restored
- **Force-pushing** — unnecessary risk; a plain push is enough for sync

## Red Flags
- You're about to run `git remote set-url origin ...` — STOP. Use `git remote add` instead.
- You finished pushing and are moving on — STOP. Did you remove the temp remote?
- The push failed with "fetch first" — the remote has diverged. Assess before force-pushing.
