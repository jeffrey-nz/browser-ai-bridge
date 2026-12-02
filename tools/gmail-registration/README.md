# Gmail registration helper

A one-session Playwright launcher for Google's official personal Gmail signup page.

## What it does

- Launches a **separate Brave profile** so it does not touch your existing browser profile or tabs.
- Opens Google's official signup page.
- Monitors for CAPTCHA, phone, identity, and two-step verification checkpoints.
- Keeps the profile between runs so a partially completed flow can be inspected/resumed manually.

## What it deliberately does not do

- Bypass or solve CAPTCHA, phone, MFA, or other Google verification.
- Generate false identity details, automate bulk account creation, or submit signup forms.
- Capture, log, or store your password.

## Run

From the repository root:

```bash
node tools/gmail-registration/register.mjs
```

Set `BRAVE_PATH` if Brave is installed somewhere else:

```bash
BRAVE_PATH=/path/to/brave node tools/gmail-registration/register.mjs
```

Use the browser window to complete the form and any Google verification yourself. When Google shows a checkpoint, the terminal reports it. Verify the resulting Gmail address and inbox yourself before considering the account created.

## Profile and privacy

The dedicated profile is stored at:

```
~/.local/share/gmail-registration/profile
```

It contains browser cookies and authentication state. Keep it private. The helper sets its directory permissions to owner-only (0700). Do not copy or share this directory.
