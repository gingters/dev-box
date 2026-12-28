# Changelog

## [0.1.3](https://github.com/gingters/dev-box/compare/v0.1.2...v0.1.3) (2026-12-28)


### Bug Fixes

* **agents:** expose agy symlink for Antigravity CLI ([0e7c18f](https://github.com/gingters/dev-box/commit/0e7c18f73ab372c0947ba4530c14bd08e0ced38b))

## [0.1.2](https://github.com/gingters/dev-box/compare/v0.1.1...v0.1.2) (2026-12-27)


### Features

* **ci:** add automated Dockerfile dependency updater with 3-day cooldown ([d930be3](https://github.com/gingters/dev-box/commit/d930be3b99a378ad47e97b7775ce04e272667322))


### Bug Fixes

* **ci:** parse Node.js SHASUMS256 without dynamic regex ([aaadaf1](https://github.com/gingters/dev-box/commit/aaadaf1345db64c762b0edad15e7776bfe15299b))
* **ci:** upload Trivy image SARIF with valid artifact locations to Code Scanning ([6c4cc4d](https://github.com/gingters/dev-box/commit/6c4cc4d4be32702a498cfb2c3da9bf2bc4fe8f15))
* **deps:** update all pinned dependencies respecting 3-day cooldown ([a92b648](https://github.com/gingters/dev-box/commit/a92b648aef4eee1c6ae096f9cc0c3dddfdda723c))
* **shell:** default container and Herdr panes to zsh ([ae0218f](https://github.com/gingters/dev-box/commit/ae0218f699e5db260ec71bc4f1b31d35126fde87))

## [0.1.1](https://github.com/gingters/dev-box/compare/v0.1.0...v0.1.1) (2026-12-17)


### Bug Fixes

* **ci:** enforce pre-push Trivy secret/CVE gates, support Immutable Releases, and pin v0.1.0 digest ([f4231b5](https://github.com/gingters/dev-box/commit/f4231b51ec80be437a870edbd7ac03a100b77210))
* **ci:** push exact scanned image, fetch baseSha files, fail-closed waivers, and idempotent release retries ([ce01a07](https://github.com/gingters/dev-box/commit/ce01a073626139c0478added17cc2fbc82ccc082))

## 0.1.0 (2026-12-17)


### Features

* initial dev-box release ([2c3a8d8](https://github.com/gingters/dev-box/commit/2c3a8d87ff8bf74767d3cfa10d13a8d8cf222efd))

## Changelog

All notable changes to this project will be documented in this file.
Releases and changelog entries are managed automatically by [Release Please](https://github.com/googleapis/release-please).
