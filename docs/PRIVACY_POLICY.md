# Sunday — Privacy Policy

**Last updated: December 26, 2026**

Sunday is built local-first: the IDE on your machine collects **no telemetry, no analytics, and no crash reports**. Without signing in, it makes only two kinds of request on its own, and you can turn both off: one update check at startup (section 2.6), and downloads of public schemas for YAML files you open (section 2.7). This policy explains when else data leaves your machine, what the hosted gateway stores if you sign in, and your rights.

## 1. Summary

| | IDE on your machine | Hosted gateway (only if you sign in) |
|---|---|---|
| Telemetry / analytics | **None, ever** | None |
| Account data | None (your own key or a local model needs no account) | Google profile: email, name, avatar URL |
| Your code / prompts | Sent only to the model provider you chose | Passed through to OpenRouter or Groq to get an answer; **never stored or logged by Sunday** |
| Request log | None | One line per request: time, account key, IP address, model, status, token estimates |
| Synced data | None | Only if you press Sync: an encrypted copy Sunday cannot read |
| Leagues | None | Only if you join: the display name you pick and your weekly XP |

## 2. Data we collect

### 2.1 When you use the IDE without signing in (your own key or a local model)

**We collect nothing.** Model requests go directly from your machine to the provider you configured (OpenRouter, Groq, Google AI Studio, or a local server such as Ollama). No Sunday-operated server is involved, apart from the update check (section 2.6).

API keys come from your environment, or you can save an OpenRouter or Google AI Studio key in **Settings**. A saved key is encrypted with your operating system's secret store (Windows DPAPI, macOS Keychain, or the Linux keyring, through Electron's `safeStorage`) and kept in `~/.sunday-ide/provider-keys.json`; Sunday refuses to save a key when no secret store is available. Keys are only ever sent to their own provider.

### 2.2 When you sign in

The desktop IDE signs in with **Google** only. To run the free hosted tier, the gateway stores the minimum it needs:

- **Google profile**: your **email address, display name, and avatar URL**. Sunday asks Google only for `openid email profile`, never for access to your Drive, mail, or anything else.
- **Google tokens**: the gateway uses your Google access token once, to check with Google who you are, and does not keep it. The IDE keeps Google's tokens and your Sunday session on your computer in `~/.sunday-ide/session.json`, readable only by your user account (file mode 0600; it is not encrypted). Signing out revokes them.
- **Sunday session**: a session token (1-hour JWT) and a refresh token (30 days, stored on the server only as a SHA-256 hash, so it cannot be recovered).
- **Sign-in check**: to stop one computer from creating many free accounts, the IDE sends a **machine ID**, a SHA-256 hash of your computer's name, your home folder path and your operating system. The gateway keeps it with your account ID for 24 hours, then deletes it.
- **Request log**: for each request the gateway writes one line: time, request ID, a key for your account, your **IP address**, method, path (without query string), model, status, latency, and estimated token counts. It never contains what you sent or what came back.
- **Daily quota**: requests are counted in memory against a 200-request daily limit, which resets at midnight UTC. When you open the account menu, the IDE also sends your current streak length, which can add bonus requests.

### 2.3 Sync (only when you press Sync)

Sync copies your memories and rules, and your chat sessions only if you turn that on, between your computers. Everything is **encrypted on your computer** before upload, with AES-256-GCM and a key made from your passphrase (PBKDF2-SHA256, 600,000 rounds). The passphrase is never stored or sent. The gateway keeps one encrypted copy per account (up to 5 MiB) with the times it was saved. Sunday cannot read it; it can see its size, when it was saved, and which account it belongs to. If you forget the passphrase, the copy cannot be recovered.

### 2.4 Weekly leagues and squads (only if you join)

Leagues are off until you join. Then the IDE sends the display name you choose (up to 64 characters) and, after your XP changes, your weekly XP. The gateway keeps your name, tier, weekly XP and squad, linked to your account. Leaving a league deletes that record.

### 2.5 What we never store

- **Your prompts, AI responses, code, or file contents.** The request log records that a request happened, never what it contained.
- **Your own provider API keys.** They never reach a Sunday server.
- **Your precise location or browsing history.**

### 2.6 Update checks

The desktop app and the VS Code extension each make **one update check about 30 seconds after startup**. It sends your platform (Windows, macOS or Linux), your current version and the release channel to the Sunday gateway, and may ask GitHub's public releases API for the latest version and its checksums. No account identifier is sent; both servers see your IP address. Turn it off in the desktop app under **Settings → Privacy → Check for updates on startup**, by setting the environment variable `SUNDAY_NO_UPDATE_CHECK=1`, or in the extension with `sunday.update.checkOnStartup`. With it off, nothing is sent until you check by hand.

### 2.7 Schema downloads for YAML files

The desktop app ships Red Hat's YAML language server. When you open a YAML file, it downloads **SchemaStore.org's public schema catalog** (once per run of the app), then the schema that matches the file (for example a GitHub Actions workflow or a Docker Compose file) or the schema URL the file itself names. Only those public URLs are requested, over https with certificates checked; no file contents and no account identifier are sent, and Sunday never fetches a schema from a private or loopback address. The sites that serve the schemas (SchemaStore.org; raw.githubusercontent.com for Kubernetes files; or the site a file names) see your IP address and which schema was requested. Turn it off under **Settings → Language → Download schemas**; with it off, nothing is downloaded and YAML files are checked for syntax only.

### 2.8 Requests that happen when you use a feature

- **Extensions view**: opening it searches [Open VSX](https://open-vsx.org) and loads extension icons from it.
- **Google AI Studio key**: when you connect one in Settings, Sunday asks Google once for its list of models, with that key, to check it before saving it. **Paste key and connect** reads your clipboard only when you click it; the clipboard's text goes nowhere except, if it is a key, to Google in that request. After that, the Agent panel and the chat window ask Google for the list when they open (cached for 10 minutes).
- **Model calls, the agent browser and MCP servers**: they contact the provider, pages and servers you chose, when you or the agent use them.

## 3. How we use the data

- **Authentication**: confirming who you are (Google profile, session tokens).
- **Quota and abuse prevention**: counting requests against the daily limit, rate limiting per IP address and account, and the machine ID check (section 2.2).
- **Features you turn on**: storing your encrypted sync copy and your league record.
- **Service operation**: debugging outages from the request log, which never requires reading your content.

We do **not** sell your data, use it for advertising, or train models on it.

## 4. Where your data goes (third parties)

When you use the hosted gateway, your requests are forwarded to **OpenRouter** or **Groq**, which process the prompt to generate a response under their own API terms and privacy policies. If a provider rate-limits a request, it may fail over to another provider; this is disclosed in the response metadata.

Other third parties:

- **Google**: handles sign-in, and Google AI Studio requests if you use your own key there.
- **Render**: hosts the gateway; the request log goes to its log storage.
- **GitHub**: the update check reads public release metadata.
- **Open VSX (Eclipse Foundation)**: serves extension search results and icons when you open the Extensions view.
- **SchemaStore.org and other public schema hosts**: serve schemas for YAML files you open (section 2.7).

We do not share data with any other third party.

## 5. Data retention

| Data | Retention | Deletion |
|---|---|---|
| Sunday session JWT | 1 hour | Expires automatically |
| Refresh tokens | 30 days, or until sign-out | Sign out, or they expire |
| Google profile (email, name, avatar URL) | While your account exists | Ask for account deletion (section 7) |
| Machine ID (sign-in check) | 24 hours | Deleted automatically |
| Request log | As long as the hosting provider keeps service logs; Sunday keeps no other copy | — |
| Daily request count | Until midnight UTC (held in memory) | Automatic |
| Encrypted sync copy | Until you replace it or ask for deletion | Ask for deletion (section 7) |
| League record | Until you leave the league | Leave the league |
| Local IDE data (sessions, memory, checkpoints, saved chats) | On your machine; daemon sessions are purged after 30 days (`SUNDAY_RETENTION_DAYS`) | Delete files under `~/.sunday/` and `~/.sunday-ide/` |

## 6. Cookies and tracking

The IDE uses **no cookies and no tracking**. The gateway sets **no cookies**: authentication uses bearer tokens. The landing website (`vivek492005.github.io/Sunday`) is a static page with no analytics.

## 7. Your rights

Whether under India's DPDP Act, the GDPR, or as a matter of our own policy, you can ask to:

- **Access**: see the personal data we hold about you (described in section 2).
- **Correct**: your profile mirrors your Google account; update it there and sign in again.
- **Delete**: sign out (revokes your tokens at once), then ask for account deletion. There is no delete button yet: a maintainer deletes your profile, sessions, encrypted sync copy and league record by hand.
- **Export**: get a copy of your stored data in a machine-readable format.
- **Withdraw consent**: stop using the hosted gateway at any time; your own key or a local model needs no account.

To make a request, open an issue at [github.com/Vivek492005/Sunday/issues](https://github.com/Vivek492005/Sunday/issues) titled "Privacy request", **without personal details**; a maintainer will reply with a private way to continue. We respond within 30 days.

## 8. Security

- **On the server**: refresh tokens are stored as SHA-256 hashes; signing keys live in the server's environment, never in code or logs; all gateway traffic is HTTPS.
- **Sign-in**: Google's flow for desktop apps, with PKCE on a loopback address (RFC 8252). As Google's documentation for installed apps describes, the app's OAuth client secret ships inside the app and is not treated as confidential; PKCE protects each sign-in.
- **On your computer**: saved provider keys are encrypted by the operating system's secret store; the session file, daemon sessions, memory and checkpoints are written readable only by your user (0600/0700); credential files are never indexed.
- **Memory search and voice input** run entirely on your computer: the models ship inside the desktop IDE, and your notes, questions, recordings and the vectors made from them never leave your machine.
- **Secret redaction**: outbound prompts pass through a redactor that strips API keys and tokens before they reach any AI provider (best effort; review sensitive content before sharing it).

No system is perfectly secure. To report a vulnerability, follow [SECURITY.md](SECURITY.md).

## 9. Children

Sunday is not directed at children under 13 (or the minimum age in your jurisdiction). We do not knowingly collect data from children.

## 10. Changes to this policy

We will announce material changes in the GitHub repository and update the "Last updated" date above. Continued use of the hosted gateway after changes constitutes acceptance.

## 11. Contact

Privacy questions or requests: open an issue at [github.com/Vivek492005/Sunday/issues](https://github.com/Vivek492005/Sunday/issues) titled "Privacy", without personal details.

---

*This policy covers the Sunday IDE and the hosted gateway at `sunday-final-ide.onrender.com`. When you use your own key or a local model, your data relationship is directly with the provider you chose.*
