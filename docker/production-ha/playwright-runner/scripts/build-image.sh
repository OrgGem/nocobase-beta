#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

REPO="${RUNNER_IMAGE_REPO:-nocobase-playwright-runner}"
TAG="${IMAGE_TAG:-0.1.0}"
GIT_SHA="$(git -C "${PROJECT_ROOT}" rev-parse HEAD 2>/dev/null || echo "local")"
GIT_BRANCH="$(git -C "${PROJECT_ROOT}" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "main")"
BUILD_TS="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

TAGS=(-t "${REPO}:${TAG}")
if [[ "${TAG}" != "latest" ]]; then
  TAGS+=(-t "${REPO}:latest")
fi
if [[ "${GIT_SHA}" != "local" ]]; then
  SHORT_SHA="${GIT_SHA:0:7}"
  if [[ "${TAG}" != "${SHORT_SHA}" ]]; then
    TAGS+=(-t "${REPO}:${SHORT_SHA}")
  fi
fi

echo "[playwright-runner] Building ${REPO}:${TAG} (sha=${GIT_SHA})..."
docker build \
  --build-arg "IMAGE_VERSION=${TAG}" \
  --build-arg "GIT_COMMIT_SHA=${GIT_SHA}" \
  --build-arg "GIT_BRANCH=${GIT_BRANCH}" \
  --build-arg "BUILD_TIMESTAMP=${BUILD_TS}" \
  "${TAGS[@]}" \
  "${PROJECT_ROOT}"

echo "[playwright-runner] Verifying baked image self-check..."
docker run --rm --security-opt no-new-privileges:true "${REPO}:${TAG}" nb-playwright-selfcheck
echo "[playwright-runner] Built and verified ${REPO}:${TAG}"
