# Changelog

## [1.8.2](https://github.com/camunda/infra-tools/compare/1.8.1...1.8.2) (2026-12-02)


### Documentation

* **plan:** record the release test results ([d0e4414](https://github.com/camunda/infra-tools/commit/d0e44143fc1ee34412625ec14286ef6c9d4fba65))

## [1.8.1](https://github.com/camunda/infra-tools/compare/1.8.0...1.8.1) (2026-12-02)


### Bug Fixes

* **jq:** republish 1.8.2 (r2) ([3886b6a](https://github.com/camunda/infra-tools/commit/3886b6a1de02429bc4c7c4c142a8bf4eefce9bcc))

## [1.8.0](https://github.com/camunda/infra-tools/compare/1.7.0...1.8.0) (2026-12-02)


### Features

* **action:** validate steps that use the action from infra-global-github-actions ([6376195](https://github.com/camunda/infra-tools/commit/6376195cec1fac0c90b5cfb8435927520d61aa1f))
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
* **jq:** publish 1.8.2 ([4ca5380](https://github.com/camunda/infra-tools/commit/4ca5380764ecd9154da4d017a48f0ef35996a209))
* **jq:** publish 1.8.2 ([a54cd14](https://github.com/camunda/infra-tools/commit/a54cd144e0e2cd2fb3ab6a1bc4b33630de514bec))
* **maven:** publish 3.9.16 ([6ffd51f](https://github.com/camunda/infra-tools/commit/6ffd51f1b084f1a8cd177ec409bc4fd7065bb415))
* **node:** publish 26.13.1 ([4ca5380](https://github.com/camunda/infra-tools/commit/4ca5380764ecd9154da4d017a48f0ef35996a209))
* **node:** publish 26.13.1 ([6ffd51f](https://github.com/camunda/infra-tools/commit/6ffd51f1b084f1a8cd177ec409bc4fd7065bb415))
* **node:** publish 26.14.0 ([4ca5380](https://github.com/camunda/infra-tools/commit/4ca5380764ecd9154da4d017a48f0ef35996a209))
* **node:** publish 26.14.0 ([a3b49c4](https://github.com/camunda/infra-tools/commit/a3b49c405440b83db0d0bc3b98ccc0ec07ba7e03))
* pre-fill the tool cache through the tool-cache input ([9779478](https://github.com/camunda/infra-tools/commit/9779478f87ad353e697759259251b2a9a0fbc88f))
* publish each platform when available, adding late platforms as a new revision ([ea06d41](https://github.com/camunda/infra-tools/commit/ea06d4113374f3aae0752c66a179a929321b4453)), closes [#48](https://github.com/camunda/infra-tools/issues/48)
* publish maven by hand and install it with the action ([3d52071](https://github.com/camunda/infra-tools/commit/3d52071a7647c7974c25dc623c90e68b9b05add4)), closes [#20](https://github.com/camunda/infra-tools/issues/20)
* push the tested tool image ([ab1dc15](https://github.com/camunda/infra-tools/commit/ab1dc15b69b1ee625060ab14d2dc1ba431a786ef))
* record published versions in git and plan from the records ([f746eab](https://github.com/camunda/infra-tools/commit/f746eaba89009f6b74a16f08c09769ff0dbc283c))
* verify the signed index in the action, read by digest ([def6c1e](https://github.com/camunda/infra-tools/commit/def6c1efca792bdcf84bd3034ba5dd27c4f13ef1))


### Bug Fixes

* **action:** fall back to ghcr.io by the reference asked for when the mirror's index fails its checks ([53bb8d8](https://github.com/camunda/infra-tools/commit/53bb8d839e453e8ac090104cf26a8def54ae3584))
* anchor the jq patterns of the record check and the action at the very end ([56658c6](https://github.com/camunda/infra-tools/commit/56658c61d0581b1ce5ebf7f274065522687189f5))
* **ci:** check record layouts against the tool definitions, and keep npm in the plan jobs only ([6a0dbba](https://github.com/camunda/infra-tools/commit/6a0dbba6a869bede167a4a1724339fe52474b275))
* **ci:** merge only the Releases App's release PR, and only when it changes the changelog and the manifest ([389cee6](https://github.com/camunda/infra-tools/commit/389cee6a549d25d1fd3280da438b07dcb4df2bcd))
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
