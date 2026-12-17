# Security Policy

## Supported Versions

Only the latest released version of `dev-box` receives security updates and rebuilt container images:

| Version | Supported |
|---|---|
| Latest release (`v0.x`) | Yes |
| Older releases | No |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately using **GitHub Private Vulnerability Reporting**:

1. Go to the **Security** tab of [gingters/dev-box](https://github.com/gingters/dev-box/security).
2. Click **Advisories** → **Report a vulnerability**.
3. Include as much detail as possible (affected file, image digest, reproduction steps, and impact).

You can expect an acknowledgement within **72 hours** and regular updates while the issue is investigated and remediated.

## Security & Supply-Chain Posture

- **Cryptographic pinning:** Base images, BuildKit syntax frontend, CI scanner containers, and build tooling are pinned by immutable **SHA-256 OCI digests**; GitHub Actions and Git repositories are pinned by **40-character commit SHAs**; binaries/tarballs are verified against explicit **SHA-256 / SHA-512 checksums**; all npm lockfiles enforce **SHA-512** integrity with `npm ci --ignore-scripts`.
- **Automated auditing:** Every commit is checked by Gitleaks (secret scanning), **zizmor** (GitHub Actions security auditing), Hadolint, ShellCheck, and Trivy (`misconfig,secret`).
- **Release artifacts:** Every GitHub Release publishes per-architecture CycloneDX SBOMs (`cdxgen`), Trivy SBOM & image vulnerability/secret scan reports (JSON, SARIF, table), `SHA256SUMS.txt`, and the immutable multi-arch OCI manifest digest.
- **No baked secrets:** OpenSSH host keys are removed at build time and generated freshly per container on first boot; agent credentials are never baked into images.
