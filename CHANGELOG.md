# Changelog

## [1.11.0](https://github.com/camunda/infra-tools/compare/1.10.0...1.11.0) (2026-12-18)


### Features

* **node:** publish 26.15.1 ([53d8419](https://github.com/camunda/infra-tools/commit/53d8419ae9b8a7894d5fb61d06355a88ea904168))

## [1.10.0](https://github.com/camunda/infra-tools/compare/1.9.0...1.10.0) (2026-12-09)


### Features

* **node:** publish 26.15.0 ([7c8fc43](https://github.com/camunda/infra-tools/commit/7c8fc43ed73c55b08a5b13cc54bc13814be4f8b7))

## [1.9.0](https://github.com/camunda/infra-tools/compare/1.8.2...1.9.0) (2026-12-03)


### Features

* **build:** declare upstream checks in tool.json and verify jq's attestation ([7fe07f2](https://github.com/camunda/infra-tools/commit/7fe07f2da25a6911a10ed6f660c7257db584e59b))

## [1.8.2](https://github.com/camunda/infra-tools/compare/1.7.0...1.8.2) (2026-12-03)


### Documentation

* **plan:** record the release test results ([6ac2e62](https://github.com/camunda/infra-tools/commit/6ac2e62aea292ab790801c29446d480869835efd))


### Features

* **action:** trust the prod index signing key ([9d9b0c9](https://github.com/camunda/infra-tools/commit/9d9b0c933020547676ea9f105346425790fa59e6))
* **action:** validate steps that use the action from infra-global-github-actions ([4b38ed8](https://github.com/camunda/infra-tools/commit/4b38ed87cb6e0cd2d2aa87b5aafe2b69de40c1ef))
* add the selected tools to the job summary with summary: true ([89fe3e7](https://github.com/camunda/infra-tools/commit/89fe3e7adf588a4cfc97a5af4af55813ceb892c6))
* alert reconciler run failures once they last a day ([b8845a1](https://github.com/camunda/infra-tools/commit/b8845a180cdf4b5295bebb025ca6eeef9e9e28b7))
* check a repository's selectors against the index with mode: validate ([d980a26](https://github.com/camunda/infra-tools/commit/d980a2609b4e0d8ba0dbb27874f686a0e1a4613d))
* **gcloud:** publish 594.0.0 ([a259c97](https://github.com/camunda/infra-tools/commit/a259c9748af059f1ea8111528c0b0dcf2312a23d))
* **gcloud:** publish 594.0.1 ([a259c97](https://github.com/camunda/infra-tools/commit/a259c9748af059f1ea8111528c0b0dcf2312a23d))
* install from the ECR mirror on EKS runners, filled by the release ([bae1f66](https://github.com/camunda/infra-tools/commit/bae1f665f6c39b40c227525ea2ab7677195d740b)), closes [#16](https://github.com/camunda/infra-tools/issues/16)
* install from the index of the pinned release without the index input ([3d29809](https://github.com/camunda/infra-tools/commit/3d29809802582dac4bf8e895ec5eb7a8edc9609d))
* install from the runner set's mirror, filled by the release ([74f1bc3](https://github.com/camunda/infra-tools/commit/74f1bc3ad8321957f8a21205102b921e137569cf))
* **java:** publish 21.0.13+100000002.0.LTS for amd64 ([e6b1546](https://github.com/camunda/infra-tools/commit/e6b154659fb17a442524f8c45f6a1ff30ed9938d))
* **java:** publish 21.0.13+100000002.0.LTS for arm64 (r2) ([cf8a3eb](https://github.com/camunda/infra-tools/commit/cf8a3eb75fbb10dfc014ea79a30ee5a7daf37059))
* **java:** publish 21.0.13+9.0.LTS ([6ffd51f](https://github.com/camunda/infra-tools/commit/6ffd51f1b084f1a8cd177ec409bc4fd7065bb415))
* **jq:** publish 1.8.2 ([afa645a](https://github.com/camunda/infra-tools/commit/afa645a76a043efc899acfab5b11b6ba5778cb28))
* **jq:** publish 1.8.2 ([a54cd14](https://github.com/camunda/infra-tools/commit/a54cd144e0e2cd2fb3ab6a1bc4b33630de514bec))
* **maven:** publish 3.9.16 ([6ffd51f](https://github.com/camunda/infra-tools/commit/6ffd51f1b084f1a8cd177ec409bc4fd7065bb415))
* **node:** publish 26.13.1 ([afa645a](https://github.com/camunda/infra-tools/commit/afa645a76a043efc899acfab5b11b6ba5778cb28))
* **node:** publish 26.13.1 ([6ffd51f](https://github.com/camunda/infra-tools/commit/6ffd51f1b084f1a8cd177ec409bc4fd7065bb415))
* **node:** publish 26.14.0 ([afa645a](https://github.com/camunda/infra-tools/commit/afa645a76a043efc899acfab5b11b6ba5778cb28))
* **node:** publish 26.14.0 ([a3b49c4](https://github.com/camunda/infra-tools/commit/a3b49c405440b83db0d0bc3b98ccc0ec07ba7e03))
* pre-fill the tool cache through the tool-cache input ([9779478](https://github.com/camunda/infra-tools/commit/9779478f87ad353e697759259251b2a9a0fbc88f))
* publish each platform when available, adding late platforms as a new revision ([ea06d41](https://github.com/camunda/infra-tools/commit/ea06d4113374f3aae0752c66a179a929321b4453)), closes [#48](https://github.com/camunda/infra-tools/issues/48)
* publish maven by hand and install it with the action ([3d52071](https://github.com/camunda/infra-tools/commit/3d52071a7647c7974c25dc623c90e68b9b05add4)), closes [#20](https://github.com/camunda/infra-tools/issues/20)
* push the tested tool image ([ab1dc15](https://github.com/camunda/infra-tools/commit/ab1dc15b69b1ee625060ab14d2dc1ba431a786ef))
* record published versions in git and plan from the records ([d9606d7](https://github.com/camunda/infra-tools/commit/d9606d70aa7f12b7748eacbb447e7b22f31bf62f))
* verify the signed index in the action, read by digest ([f62ae9d](https://github.com/camunda/infra-tools/commit/f62ae9d6596d7b2ab57f392d437a1087ae7943df))


### Bug Fixes

* **action:** fall back to ghcr.io by the reference asked for when the mirror's index fails its checks ([1786769](https://github.com/camunda/infra-tools/commit/17867693d667df903bc87c99b51fbb42626e5533))
* anchor the jq patterns of the record check and the action at the very end ([b8a5d40](https://github.com/camunda/infra-tools/commit/b8a5d40b4df31e737e90558641d8368d5f1ac6e9))
* **ci:** check record layouts against the tool definitions, and keep npm in the plan jobs only ([6062b52](https://github.com/camunda/infra-tools/commit/6062b52eb05a8380c8c221d729477dafa3c79eb8))
* **ci:** merge only the Releases App's release PR, and only when it changes the changelog and the manifest ([c5db1f0](https://github.com/camunda/infra-tools/commit/c5db1f06db9f4d1a17a1576c093fc51a07fc6f05))
* cut releases only from record commits and action changes ([a8bf802](https://github.com/camunda/infra-tools/commit/a8bf802d9a7a411c606e2d51168f8c23a6bcbfe3))
* merge the release PR from a tested script that reports whether it merged or only enabled auto-merge ([614a0eb](https://github.com/camunda/infra-tools/commit/614a0eb7e32d3604c2d1361cb2a99a110a4ae01e))

## [1.7.0](https://github.com/camunda/infra-tools/compare/1.6.0...1.7.0) (2026-12-01)


### Features

* **node:** publish 26.14.0 ([a3b49c4](https://github.com/camunda/infra-tools/commit/a3b49c405440b83db0d0bc3b98ccc0ec07ba7e03))

## [1.6.0](https://github.com/camunda/infra-tools/compare/1.5.0...1.6.0) (2026-11-25)


### Features

* alert reconciler run failures once they last a day ([b8845a1](https://github.com/camunda/infra-tools/commit/b8845a180cdf4b5295bebb025ca6eeef9e9e28b7))

## [1.5.0](https://github.com/camunda/infra-tools/compare/1.4.0...1.5.0) (2026-11-25)


### Features

* **jq:** publish 1.8.2 ([a54cd14](https://github.com/camunda/infra-tools/commit/a54cd144e0e2cd2fb3ab6a1bc4b33630de514bec))

## [1.4.0](https://github.com/camunda/infra-tools/compare/1.3.0...1.4.0) (2026-11-24)


### Features

* **gcloud:** publish 594.0.0 ([a259c97](https://github.com/camunda/infra-tools/commit/a259c9748af059f1ea8111528c0b0dcf2312a23d))
* **gcloud:** publish 594.0.1 ([a259c97](https://github.com/camunda/infra-tools/commit/a259c9748af059f1ea8111528c0b0dcf2312a23d))

## [1.3.0](https://github.com/camunda/infra-tools/compare/1.2.0...1.3.0) (2026-11-24)


### Features

* install from the ECR mirror on EKS runners, filled by the release ([bae1f66](https://github.com/camunda/infra-tools/commit/bae1f665f6c39b40c227525ea2ab7677195d740b)), closes [#16](https://github.com/camunda/infra-tools/issues/16)

## [1.2.0](https://github.com/camunda/infra-tools/compare/1.1.0...1.2.0) (2026-11-23)


### Features

* **java:** publish 21.0.13+100000002.0.LTS for amd64 ([e6b1546](https://github.com/camunda/infra-tools/commit/e6b154659fb17a442524f8c45f6a1ff30ed9938d))
* **java:** publish 21.0.13+100000002.0.LTS for arm64 (r2) ([cf8a3eb](https://github.com/camunda/infra-tools/commit/cf8a3eb75fbb10dfc014ea79a30ee5a7daf37059))
* publish each platform when available, adding late platforms as a new revision ([ea06d41](https://github.com/camunda/infra-tools/commit/ea06d4113374f3aae0752c66a179a929321b4453)), closes [#48](https://github.com/camunda/infra-tools/issues/48)

## [1.1.0](https://github.com/camunda/infra-tools/compare/1.0.0...1.1.0) (2026-11-20)


### Features

* install from the runner set's mirror, filled by the release ([74f1bc3](https://github.com/camunda/infra-tools/commit/74f1bc3ad8321957f8a21205102b921e137569cf))

## 1.0.0 (2026-11-19)


### Features

* add the selected tools to the job summary with summary: true ([89fe3e7](https://github.com/camunda/infra-tools/commit/89fe3e7adf588a4cfc97a5af4af55813ceb892c6))
* check a repository's selectors against the index with mode: validate ([d980a26](https://github.com/camunda/infra-tools/commit/d980a2609b4e0d8ba0dbb27874f686a0e1a4613d))
* install from the index of the pinned release without the index input ([3d29809](https://github.com/camunda/infra-tools/commit/3d29809802582dac4bf8e895ec5eb7a8edc9609d))
* **java:** publish 21.0.13+9.0.LTS ([6ffd51f](https://github.com/camunda/infra-tools/commit/6ffd51f1b084f1a8cd177ec409bc4fd7065bb415))
* **maven:** publish 3.9.16 ([6ffd51f](https://github.com/camunda/infra-tools/commit/6ffd51f1b084f1a8cd177ec409bc4fd7065bb415))
* **node:** publish 26.13.1 ([6ffd51f](https://github.com/camunda/infra-tools/commit/6ffd51f1b084f1a8cd177ec409bc4fd7065bb415))
* pre-fill the tool cache through the tool-cache input ([9779478](https://github.com/camunda/infra-tools/commit/9779478f87ad353e697759259251b2a9a0fbc88f))
* publish maven by hand and install it with the action ([3d52071](https://github.com/camunda/infra-tools/commit/3d52071a7647c7974c25dc623c90e68b9b05add4)), closes [#20](https://github.com/camunda/infra-tools/issues/20)
* push the tested tool image ([ab1dc15](https://github.com/camunda/infra-tools/commit/ab1dc15b69b1ee625060ab14d2dc1ba431a786ef))


### Bug Fixes

* cut releases only from record commits and action changes ([a8bf802](https://github.com/camunda/infra-tools/commit/a8bf802d9a7a411c606e2d51168f8c23a6bcbfe3))
* merge the release PR from a tested script that reports whether it merged or only enabled auto-merge ([614a0eb](https://github.com/camunda/infra-tools/commit/614a0eb7e32d3604c2d1361cb2a99a110a4ae01e))
