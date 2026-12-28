.PHONY: build release frontend install test run clean

BUILD_TIME := $(shell date '+%Y-%m-%d %H:%M')
NPM := npm

build: frontend
	CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X 'main.buildTime=$(BUILD_TIME)'" -o rackops .

release: frontend
	mkdir -p dist
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "-s -w -X 'main.buildTime=$(BUILD_TIME)'" -o dist/rackops-linux-amd64 .
	CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags "-s -w -X 'main.buildTime=$(BUILD_TIME)'" -o dist/rackops-linux-arm64 .
	cd dist && sha256sum rackops-linux-amd64 rackops-linux-arm64 > SHA256SUMS.txt

install:
	cd web && $(NPM) ci --include=dev --no-audit --no-fund

frontend:
	@cd web && if [ ! -d node_modules ]; then $(NPM) ci --include=dev --no-audit --no-fund; fi && $(NPM) run build

test:
	go test ./...

run: build
	./rackops

clean:
	rm -rf web/dist dist rackops
