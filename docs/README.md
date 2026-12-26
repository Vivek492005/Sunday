# Sunday documentation

Start at the top and stop when you have what you need.

## Reading path

1. **[Install](INSTALL.md)**: get the IDE running (Windows; other platforms in the main README).
2. **[Quick start](../README.md#-quick-start)**: first session, in the main README.
3. **[Provider setup](PROVIDER_SETUP.md)**: connect OpenRouter, Groq or a local model.
4. **[Architecture](ARCHITECTURE.md)**: how the IDE, daemon, gateway and tools fit together.
   **[Code map](CODE_MAP.md)**: where each piece lives and where to start a change.
5. **[Security](SECURITY.md)**: what the agent may and may not do, and how to report a problem.
6. **[Eval](EVAL.md)**: how agent quality is measured; results are in the [scoreboard](SCOREBOARD.md).
7. **[Contributing](../CONTRIBUTING.md)**: build, test and send a change.
8. **[Troubleshooting](TROUBLESHOOTING.md)**: when something goes wrong.

## Reference

| Topic | Docs |
|---|---|
| Using Sunday | [FAQ](FAQ.md) · [Glossary](GLOSSARY.md) · [Deep dive](SUNDAY_COMPLETE_GUIDE.md) · [Voice](VOICE.md) · [Accessibility](ACCESSIBILITY.md) · [Microsoft-only extensions and alternatives](MICROSOFT_EXTENSIONS.md) |
| Safety | [Security](SECURITY.md) · [Threat model](THREAT_MODEL.md) · [Sandbox](SANDBOX.md) · [Audit reports](audit/) |
| Privacy and legal | [How privacy works](PRIVACY.md) · [Privacy policy](PRIVACY_POLICY.md) · [Terms of service](TERMS_OF_SERVICE.md) |
| Quality | [Eval harness](EVAL.md) · [Scoreboard](SCOREBOARD.md) · [Performance](PERFORMANCE.md) · [Positioning (draft)](POSITIONING.md) |
| Design decisions | [Architecture decision records](adr/) |
| Releases | [Changelog](../CHANGELOG.md) · [Release notes](releases/) · [SBOM](sbom.json) |

## Other folders

- **[maintainers/](maintainers/)**: releasing, packaging, publishing, release gates and
  runbooks. Only needed if you cut releases.
- **[launch/](launch/)**: launch posts and benchmark write-ups.
- **[internal/](internal/)**: planning docs, phase audits and progress tracking. History, not
  instructions.
