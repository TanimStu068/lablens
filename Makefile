# LabLens developer commands.
#
# GNU Make works on Linux and macOS out of the box. On Windows, run the
# equivalent pnpm scripts directly (PowerShell has no make by default):
#
#   make install  ->  pnpm install
#   make dev      ->  pnpm dev
#   make build    ->  pnpm build
#   make test     ->  pnpm test
#   make lint     ->  pnpm lint
#   make check    ->  pnpm lint && pnpm typecheck && pnpm test && pnpm build

PNPM ?= pnpm

.DEFAULT_GOAL := help
.PHONY: help install dev build test lint typecheck format format-check check clean

help: ## Show this help
	@echo "LabLens developer commands:"
	@echo ""
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
		| awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

install: ## Install workspace dependencies
	$(PNPM) install

dev: ## Start the API server and dashboard together
	$(PNPM) dev

build: ## Build every workspace package
	$(PNPM) build

test: ## Run the vitest suite
	$(PNPM) test

lint: ## Run ESLint with type-aware rules
	$(PNPM) lint

typecheck: ## Type-check every workspace package
	$(PNPM) typecheck

format: ## Format the repository with Prettier
	$(PNPM) format

format-check: ## Check formatting without writing
	$(PNPM) format:check

check: lint typecheck test build ## Run lint, typecheck, test and build

clean: ## Remove build output
	$(PNPM) clean
