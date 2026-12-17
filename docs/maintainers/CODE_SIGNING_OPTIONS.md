# Code signing: options and costs

Sunday's installers are not signed on any platform. Windows shows
"Windows protected your PC" (SmartScreen) and macOS refuses to open the app
until the user allows it in System Settings. Signing is the one release fix
that costs money, so it is the maintainer's decision. Nothing has been bought.

Prices were checked on 17 December 2026 and change often. Confirm them on the
vendor's own page before paying.

## Summary

| Platform | Option | Cost | Works for Sunday? |
|---|---|---|---|
| Windows | SignPath Foundation | Free for qualifying open-source projects | **Try first.** Sunday is Apache-2.0 on a public repository. Eligibility is decided by SignPath. |
| Windows | Azure Artifact Signing (was Trusted Signing), Basic | $9.99 a month, 5,000 signatures | **Not today.** Public-trust certificates go to organizations in the US, Canada, EU and UK, and to individuals in the US and Canada only. |
| Windows | OV certificate from a certificate authority | About $150–300 a year (Microsoft's figure); CA list prices run higher | Yes, anywhere. Keys must be on a hardware token or cloud HSM, and certificates now last at most about 15 months. |
| Windows | EV certificate | More than OV | No benefit over OV any more: Microsoft treats EV like OV for SmartScreen. |
| macOS | Apple Developer Program | $99 a year | Yes. Includes Developer ID signing and notarization at no extra charge. |
| Linux | GPG signature for the AppImage / tarball | Free | Yes. Linux does not check it; it lets users verify the download. |

## Windows

**SmartScreen still warns for a while after signing.** A newly signed file
shows a warning until the certificate builds download reputation. Signing
removes the "unknown publisher" label at once and the warning fades as people
install it.

1. **SignPath Foundation (free).** Microsoft's code-signing page lists it as
   free signing for open-source projects: SignPath signs builds from a public
   CI pipeline with its own certificate. Apply on SignPath's site; they check
   the project. Cost: none. Work: connect the release workflow to SignPath.
2. **Azure Artifact Signing.** Basic is $9.99 a month per account with 5,000
   signatures, Premium $99.99 with 100,000, and $0.005 per extra signature.
   Microsoft's documentation limits public-trust certificates to
   organizations in the US, Canada, EU and UK, and individual developers in
   the US and Canada; Microsoft says it is working on other countries with no
   date. An India-based individual or college project cannot enrol today.
3. **OV certificate.** Microsoft's own table puts OV at $150–300 a year.
   Certificate authorities' list prices vary widely (Sectigo's page starts
   above $500 a year on a multi-year plan; resellers list about $220). Since
   2023 the private key must live on a FIPS 140-2 hardware token or a cloud
   HSM, which adds a token (SSL.com lists one at $379) or a cloud-signing
   plan. Since February 2026 public code-signing certificates are valid for at
   most about 459 days.

## macOS

The Apple Developer Program costs $99 a year (or the local equivalent) and
includes a Developer ID certificate and notarization. Without it, every Mac
user must allow the app by hand. Accredited educational institutions can ask
Apple to waive the fee for the institution's own membership; a student's
personal membership pays the fee.

Work once paid: add the Developer ID certificate and an app-specific password
as GitHub secrets, set `mac.notarize` in `electron-builder.yml`, and keep the
release smoke gate, which already launches the macOS app.

## Linux

Linux does not check signatures on AppImages or tarballs. A free GPG key
lets careful users verify a download, alongside the SHA256SUMS file the
release already publishes. Low value; do it with the others.

## Recommendation

1. Apply to SignPath Foundation for Windows (free).
2. If Mac users matter for the evaluation, pay for the Apple Developer
   Program ($99/year).
3. Revisit Azure Artifact Signing when it opens to India; it is the cheapest
   paid Windows option.

Until then the release notes keep saying the installers are unsigned and how
to open them.

## Sources

- Microsoft, [code signing options for Windows apps](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options) (OV cost, SignPath, EV treated like OV)
- Microsoft, [SmartScreen reputation](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)
- Microsoft, [Artifact Signing pricing](https://azure.microsoft.com/en-us/pricing/details/artifact-signing/) and [changing the SKU](https://learn.microsoft.com/en-us/azure/trusted-signing/how-to-change-sku)
- Microsoft, [MSIX signing overview](https://learn.microsoft.com/en-us/windows/msix/package/signing-package-overview) (who can get public-trust certificates)
- Microsoft Q&A, [Trusted Signing for other countries](https://learn.microsoft.com/en-us/answers/questions/2243504/trusted-signing-for-other-countries)
- Apple, [membership details](https://developer.apple.com/programs/whats-included/) and [enrollment](https://developer.apple.com/support/enrollment)
- Sectigo, [code signing certificates](https://sectigo.com/ssl-certificates-tls/code-signing); SSL.com, [OV code signing](https://www.ssl.com/certificates/code-signing/buy/)
- Electron, [code signing](https://electronjs.org/docs/latest/tutorial/code-signing)
