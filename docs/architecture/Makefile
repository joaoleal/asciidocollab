# Turning the architecture model into something to look at.
#
# The model beside this file is LikeC4 source. These targets render it: a single
# self-contained page to open or send to someone, a static site to host, and a
# dev server that reloads while the sources are edited.
#
# Paths are resolved from this file rather than from the working directory, so
# the targets behave the same whether they are run here, from the repository
# root with `make -C docs/architecture`, or through `-f`.
#
# Everything runs through `npx`, so nothing is installed into the workspace and
# there is no lockfile to keep current. The version is pinned here instead,
# because `@latest` would render a different page next month. Keep it at or above
# the version of the LikeC4 skill in `.agents/skills/likec4-dsl`, which is what
# an agent edits these files with. Override it to try a newer one:
#
#     make architecture LIKEC4_VERSION=1.63.0
#
# Output goes to `build/` beside the sources, which the root `.gitignore` covers.
#
# This file is not part of the gate. `pnpm gate` is what decides whether a change
# is sound; these targets only produce documentation.

LIKEC4_VERSION ?= 1.62.0
LIKEC4 := npx --yes likec4@$(LIKEC4_VERSION)

MODEL := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))

OUT := $(MODEL)/build
PAGE := $(OUT)/index.html
SITE := $(OUT)/site

.DEFAULT_GOAL := help

.PHONY: help architecture architecture-site architecture-serve architecture-validate architecture-clean

help: ## List the targets
	@grep -hE '^[a-z][a-z-]*:.*## ' $(MAKEFILE_LIST) \
		| sort \
		| awk 'BEGIN { FS = ":.*## " } { printf "  %-24s %s\n", $$1, $$2 }'

# One file with every script, style and font inlined. It opens from the
# filesystem with no server and no network, which is what makes it something
# that can be sent to a reviewer rather than described to them.
#
# Always built, never skipped as up to date: make would not notice a different
# LIKEC4_VERSION or a deleted layout, and would leave the old page in place.
architecture: ## Build one self-contained HTML page and print its path
	@mkdir -p $(OUT)
	$(LIKEC4) build $(MODEL) \
		--output-single-file \
		--output $(OUT) \
		--title 'AsciiDoCollab architecture'
	@echo
	@echo "Open $(PAGE)"

architecture-site: ## Build the static site, for hosting
	@mkdir -p $(SITE)
	$(LIKEC4) build $(MODEL) --output $(SITE) --title 'AsciiDoCollab architecture'
	@echo
	@echo "Serve $(SITE)"

architecture-serve: ## Serve the model on a dev server, reloading as it is edited
	$(LIKEC4) start $(MODEL)

architecture-validate: ## Parse the sources and lay out every view
	$(LIKEC4) validate --max-warnings 0 $(MODEL)

architecture-clean: ## Remove the generated pages
	rm -rf $(OUT)
