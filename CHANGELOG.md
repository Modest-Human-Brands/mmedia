# Changelog

## v0.1.18

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.17...v0.1.18)

### 🚀 Enhancements

- Enhance S3 upload functionality with cache control and update video transformation checks ([c4532ee](https://github.com/Modest-Human-Brands/mmedia/commit/c4532ee))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.17

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.16...v0.1.17)

### 🚀 Enhancements

- Enhance media transformation service with job status tracking and progress reporting ([31e8ea6](https://github.com/Modest-Human-Brands/mmedia/commit/31e8ea6))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.16

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.15...v0.1.16)

### 🚀 Enhancements

- Add S3 client and dir upload functionality for media publishing ([0e8a3d1](https://github.com/Modest-Human-Brands/mmedia/commit/0e8a3d1))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.15

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.14...v0.1.15)

### 🚀 Enhancements

- Implement upload polling mechanism and update related configurations ([088d970](https://github.com/Modest-Human-Brands/mmedia/commit/088d970))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.14

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.13...v0.1.14)

### 💅 Refactors

- Update API key validation to return structured error responses ([43c2b00](https://github.com/Modest-Human-Brands/mmedia/commit/43c2b00))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.13

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.12...v0.1.13)

### 🚀 Enhancements

- Update HTTP client to use ofetch and refactor notify-drive to utilize new client ([93bc0df](https://github.com/Modest-Human-Brands/mmedia/commit/93bc0df))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.12

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.11...v0.1.12)

### 🚀 Enhancements

- Implement presigned uploads and zip creation endpoints ([7e793dd](https://github.com/Modest-Human-Brands/mmedia/commit/7e793dd))

### 🏡 Chore

- Update @opentelemetry and @typescript-eslint packages to latest versions ([e000bac](https://github.com/Modest-Human-Brands/mmedia/commit/e000bac))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.11

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.10...v0.1.11)

### 🚀 Enhancements

- Update Dockerfile for Debian base, add GPU support in docker-compose, and enhance health check ([1b1700d](https://github.com/Modest-Human-Brands/mmedia/commit/1b1700d))
- Update environment variables, enhance webhook handling, and refactor media processing logic ([627b9c7](https://github.com/Modest-Human-Brands/mmedia/commit/627b9c7))
- Enhance hardware encoding support, update health check response ([9f5f993](https://github.com/Modest-Human-Brands/mmedia/commit/9f5f993))
- Add end-to-end testing setup with Docker Compose and drive stub ([476ebc9](https://github.com/Modest-Human-Brands/mmedia/commit/476ebc9))
- Add video optimization support, enhance job handling, and improve error management ([da0e70a](https://github.com/Modest-Human-Brands/mmedia/commit/da0e70a))
- Add audio optimization support, enhance media probing, and update related tests ([acaad36](https://github.com/Modest-Human-Brands/mmedia/commit/acaad36))
- Implement SSIM-based quality gate for image and video optimization, enhance output metadata ([794a531](https://github.com/Modest-Human-Brands/mmedia/commit/794a531))
- Enhance optimize job handling with progress tracking and time limits ([c3ad3c2](https://github.com/Modest-Human-Brands/mmedia/commit/c3ad3c2))

### 💅 Refactors

- Migrate from Cloudflare R2 to S3-compatible storage ([51b48c5](https://github.com/Modest-Human-Brands/mmedia/commit/51b48c5))
- Remove unused utility functions and files ([ba6a849](https://github.com/Modest-Human-Brands/mmedia/commit/ba6a849))
- Remove Motia logging and optimize service, introduce stream and transform services ([33390e1](https://github.com/Modest-Human-Brands/mmedia/commit/33390e1))
- Rename MOTIA_MMEDIA environment variables to III_MMEDIA ([3b7f279](https://github.com/Modest-Human-Brands/mmedia/commit/3b7f279))

### 🏡 Chore

- Update dependencies and package manager version ([d5394fa](https://github.com/Modest-Human-Brands/mmedia/commit/d5394fa))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.10

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.9...v0.1.10)

### 🚀 Enhancements

- Update environment variables and refactor media processing logic for improved consistency ([c8912bc](https://github.com/Modest-Human-Brands/mmedia/commit/c8912bc))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.9

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.8...v0.1.9)

### 🚀 Enhancements

- Update configuration and dependencies ([99adc87](https://github.com/Modest-Human-Brands/mmedia/commit/99adc87))
- Add media transformation request and response handling ([4fe870c](https://github.com/Modest-Human-Brands/mmedia/commit/4fe870c))
- Enhance media metadata retrieval and update documentation ([52d70ef](https://github.com/Modest-Human-Brands/mmedia/commit/52d70ef))
- Add stream management endpoints and utility functions for HLS URL and room name generation ([6933bd7](https://github.com/Modest-Human-Brands/mmedia/commit/6933bd7))
- Require x-org-Id header for media metadata retrieval and update related documentation ([c5180fd](https://github.com/Modest-Human-Brands/mmedia/commit/c5180fd))
- Implement x-api-key authentication for media and stream endpoints ([96ceee9](https://github.com/Modest-Human-Brands/mmedia/commit/96ceee9))
- Update readme with x-api-key usage and enhance media processing logic ([4f7ef99](https://github.com/Modest-Human-Brands/mmedia/commit/4f7ef99))

### 🏡 Chore

- Update .prettierignore and README.md for clarity and formatting ([dd5089e](https://github.com/Modest-Human-Brands/mmedia/commit/dd5089e))

### ❤️ Contributors

- Shirsendu Bairagi <shirsendu2001@gmail.com>

## v0.1.8

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.7...v0.1.8)

### 💅 Refactors

- Implement new media metadata handling; replace deprecated methods ([b7f0a09](https://github.com/Modest-Human-Brands/mmedia/commit/b7f0a09))

### 🏡 Chore

- Update dependencies and improve media metadata handling ([8b5d22e](https://github.com/Modest-Human-Brands/mmedia/commit/8b5d22e))
- Update dependencies and devDependencies in package.json ([3c17200](https://github.com/Modest-Human-Brands/mmedia/commit/3c17200))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.7

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.6...v0.1.7)

### 🩹 Fixes

- Add jq installation to Dockerfile for iii-installer ([71d9dd7](https://github.com/Modest-Human-Brands/mmedia/commit/71d9dd7))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.6

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.5...v0.1.6)

### 🚀 Enhancements

- Integrate LiveKit for streaming functionality ([bed10f5](https://github.com/Modest-Human-Brands/mmedia/commit/bed10f5))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.5

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.4...v0.1.5)

### 🏡 Chore

- Add .editorconfig and update Dockerfile and env.d.ts for consistency ([14a389e](https://github.com/Modest-Human-Brands/mmedia/commit/14a389e))
- Update Dockerfile and workflows to use latest action versions; add get-dimension utility ([3a69c1d](https://github.com/Modest-Human-Brands/mmedia/commit/3a69c1d))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.4

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.3...v0.1.4)

### 🏡 Chore

- Update environment variables and dependencies ([bfdab15](https://github.com/Modest-Human-Brands/mmedia/commit/bfdab15))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.3

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.2...v0.1.3)

### 🚀 Enhancements

- Add media transformer step for image and video transcoding ([50d34ae](https://github.com/Modest-Human-Brands/mmedia/commit/50d34ae))

### 🩹 Fixes

- Enhance media transformation with state management and timeout handling ([1ec0a6c](https://github.com/Modest-Human-Brands/mmedia/commit/1ec0a6c))
- Update error logging message in media GET handler ([7b2c2c1](https://github.com/Modest-Human-Brands/mmedia/commit/7b2c2c1))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.2

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.1...v0.1.2)

### 🩹 Fixes

- Auto clean corrupted files ([fbdddb5](https://github.com/Modest-Human-Brands/mmedia/commit/fbdddb5))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.1

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.1.0...v0.1.1)

### 🏡 Chore

- Deps updated ([1ddfc4f](https://github.com/Modest-Human-Brands/mmedia/commit/1ddfc4f))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.1.0

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.0.3...v0.1.0)

### 🚀 Enhancements

- ⚠️ Transcoding media added ([ad7e9bf](https://github.com/Modest-Human-Brands/mmedia/commit/ad7e9bf))

### 🏡 Chore

- Update dependencies and package manager version ([03f5605](https://github.com/Modest-Human-Brands/mmedia/commit/03f5605))

#### ⚠️ Breaking Changes

- ⚠️ Transcoding media added ([ad7e9bf](https://github.com/Modest-Human-Brands/mmedia/commit/ad7e9bf))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.0.3

[compare changes](https://github.com/Modest-Human-Brands/mmedia/compare/v0.0.2...v0.0.3)

### 🩹 Fixes

- Ensure proper type casting for OME_API_AUTH key ([9c1c8c5](https://github.com/Modest-Human-Brands/mmedia/commit/9c1c8c5))

### ❤️ Contributors

- Shirsendu Bairagi <shirsendu2001@gmail.com>

## v0.0.2

### 🚀 Enhancements

- Add production configuration and new API endpoints ([370cf52](https://github.com/Modest-Human-Brands/mmedia/commit/370cf52))

### 🏡 Chore

- Initialize project with essential configurations and dependencies ([670fcaf](https://github.com/Modest-Human-Brands/mmedia/commit/670fcaf))
- Packages updated ([74cab5d](https://github.com/Modest-Human-Brands/mmedia/commit/74cab5d))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))

## v0.0.2

### 🚀 Enhancements

- Add production configuration and new API endpoints ([370cf52](https://github.com/Modest-Human-Brands/mmedia/commit/370cf52))

### 🏡 Chore

- Initialize project with essential configurations and dependencies ([670fcaf](https://github.com/Modest-Human-Brands/mmedia/commit/670fcaf))
- Packages updated ([74cab5d](https://github.com/Modest-Human-Brands/mmedia/commit/74cab5d))

### ❤️ Contributors

- Shirsendu Bairagi ([@shba007](https://github.com/shba007))
